const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');
const { createNotification } = require('../utils/notify');

const router = express.Router();

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

// POST /api/questions/:id/answers - post an answer
router.post('/questions/:id/answers', requireAuth, async (req, res) => {
  try {
    const questionId = parsePositiveInt(req.params.id);
    if (!questionId) {
      return res.status(400).json({ error: 'Invalid question ID.' });
    }

    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (body.length < 5) {
      return res.status(400).json({ error: 'Answer must be at least 5 characters.' });
    }

    const questionExists = await pool.query(
      'SELECT id, user_id, title FROM questions WHERE id = $1',
      [questionId]
    );
    if (questionExists.rows.length === 0) {
      return res.status(404).json({ error: 'Question not found.' });
    }

    const result = await pool.query(
      `INSERT INTO answers (question_id, user_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, question_id, user_id AS author_id, body, is_best, created_at`,
      [questionId, req.user.id, body]
    );

    const question = questionExists.rows[0];
    await createNotification({
      userId: question.user_id,
      actorId: req.user.id,
      questionId,
      type: 'answer',
      message: `${req.user.name} answered your question: "${question.title}"`,
    });

    res.status(201).json({
      answer: {
        ...result.rows[0],
        author_name: req.user.name,
        vote_count: 0,
        user_has_voted: false,
        comments: [],
      },
    });
  } catch (err) {
    console.error('Create answer error:', err);
    res.status(500).json({ error: 'Failed to post answer.' });
  }
});

// PUT /api/answers/:id - edit own answer
router.put('/answers/:id', requireAuth, async (req, res) => {
  try {
    const answerId = parsePositiveInt(req.params.id);
    if (!answerId) {
      return res.status(400).json({ error: 'Invalid answer ID.' });
    }

    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (body.length < 5) {
      return res.status(400).json({ error: 'Answer must be at least 5 characters.' });
    }

    const existing = await pool.query('SELECT id, user_id FROM answers WHERE id = $1', [answerId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Answer not found.' });
    }
    if (existing.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ error: 'You can only edit your own answers.' });
    }

    const result = await pool.query(
      `UPDATE answers
       SET body = $1
       WHERE id = $2
       RETURNING id, question_id, user_id AS author_id, body, is_best, created_at`,
      [body, answerId]
    );

    res.json({ answer: result.rows[0] });
  } catch (err) {
    console.error('Update answer error:', err);
    res.status(500).json({ error: 'Failed to update answer.' });
  }
});

// DELETE /api/answers/:id - delete own answer
router.delete('/answers/:id', requireAuth, async (req, res) => {
  try {
    const answerId = parsePositiveInt(req.params.id);
    if (!answerId) {
      return res.status(400).json({ error: 'Invalid answer ID.' });
    }

    const existing = await pool.query('SELECT id, user_id FROM answers WHERE id = $1', [answerId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Answer not found.' });
    }
    if (existing.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ error: 'You can only delete your own answers.' });
    }

    await pool.query('DELETE FROM answers WHERE id = $1', [answerId]);
    res.json({ message: 'Answer deleted successfully.' });
  } catch (err) {
    console.error('Delete answer error:', err);
    res.status(500).json({ error: 'Failed to delete answer.' });
  }
});

// POST /api/answers/:id/vote - toggle upvote on an answer
router.post('/answers/:id/vote', requireAuth, async (req, res) => {
  try {
    const answerId = parsePositiveInt(req.params.id);
    if (!answerId) {
      return res.status(400).json({ error: 'Invalid answer ID.' });
    }

    const existing = await pool.query('SELECT id, user_id FROM answers WHERE id = $1', [answerId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Answer not found.' });
    }
    if (existing.rows[0].user_id === req.user.id) {
      return res.status(400).json({ error: 'You cannot upvote your own answer.' });
    }

    const deleted = await pool.query(
      'DELETE FROM votes WHERE answer_id = $1 AND user_id = $2 RETURNING answer_id',
      [answerId, req.user.id]
    );

    let voted = false;
    if (deleted.rowCount === 0) {
      await pool.query(
        'INSERT INTO votes (answer_id, user_id) VALUES ($1, $2) ON CONFLICT (answer_id, user_id) DO NOTHING',
        [answerId, req.user.id]
      );
      voted = true;
    }

    const countResult = await pool.query(
      'SELECT COUNT(*)::int AS vote_count FROM votes WHERE answer_id = $1',
      [answerId]
    );

    res.json({
      answer_id: answerId,
      voted,
      vote_count: countResult.rows[0].vote_count,
    });
  } catch (err) {
    console.error('Toggle vote error:', err);
    res.status(500).json({ error: 'Failed to update vote.' });
  }
});

// PATCH /api/answers/:id/best - question author marks/unmarks best answer
router.patch('/answers/:id/best', requireAuth, async (req, res) => {
  const answerId = parsePositiveInt(req.params.id);
  if (!answerId) {
    return res.status(400).json({ error: 'Invalid answer ID.' });
  }

  let client;
  try {
    const lookup = await pool.query(
      `SELECT a.id, a.question_id, a.is_best, a.user_id AS answer_author_id,
              q.user_id AS question_author_id, q.title AS question_title
       FROM answers a
       JOIN questions q ON q.id = a.question_id
       WHERE a.id = $1`,
      [answerId]
    );

    const row = lookup.rows[0];
    if (!row) {
      return res.status(404).json({ error: 'Answer not found.' });
    }
    if (row.question_author_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the question author can mark the best answer.' });
    }

    const nextBestState = !row.is_best;

    client = await pool.connect();
    await client.query('BEGIN');

    if (nextBestState) {
      await client.query(
        'UPDATE answers SET is_best = FALSE WHERE question_id = $1 AND is_best = TRUE',
        [row.question_id]
      );
    }

    await client.query('UPDATE answers SET is_best = $1 WHERE id = $2', [nextBestState, answerId]);
    await client.query('COMMIT');

    if (nextBestState) {
      await createNotification({
        userId: row.answer_author_id,
        actorId: req.user.id,
        questionId: row.question_id,
        type: 'best_answer',
        message: `${req.user.name} marked your answer as Best Answer on "${row.question_title}"`,
      });
    }

    res.json({
      answer_id: answerId,
      question_id: row.question_id,
      is_best: nextBestState,
    });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    console.error('Mark best answer error:', err);
    res.status(500).json({ error: 'Failed to mark best answer.' });
  } finally {
    if (client) {
      client.release();
    }
  }
});

module.exports = router;