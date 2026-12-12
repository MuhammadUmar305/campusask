const express = require('express');
const pool = require('../config/db');
const { requireAuth, optionalAuth } = require('../middleware/auth');

const router = express.Router();

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function validateQuestionInput(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  const questionBody = typeof body?.body === 'string' ? body.body.trim() : '';
  const course = typeof body?.course === 'string' ? body.course.trim() : '';
  const semester = parsePositiveInt(body?.semester);

  if (title.length < 5 || title.length > 200) {
    return { error: 'Title must be between 5 and 200 characters.' };
  }
  if (questionBody.length < 10) {
    return { error: 'Question details must be at least 10 characters.' };
  }
  if (course.length < 2 || course.length > 100) {
    return { error: 'Course name must be between 2 and 100 characters.' };
  }
  if (!semester || semester > 12) {
    return { error: 'Semester must be a number between 1 and 12.' };
  }

  return { data: { title, body: questionBody, course, semester } };
}

// GET /api/questions/courses - distinct courses with counts
router.get('/courses', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT course, COUNT(*)::int AS question_count
      FROM questions
      GROUP BY course
      ORDER BY question_count DESC, course ASC
    `);
    res.json({ courses: result.rows });
  } catch (err) {
    console.error('Fetch courses error:', err);
    res.status(500).json({ error: 'Failed to fetch courses.' });
  }
});

// GET /api/questions - feed with filters, search, sort & pagination
router.get('/', async (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const course = typeof req.query.course === 'string' ? req.query.course.trim() : '';
    const semester = req.query.semester ? parsePositiveInt(req.query.semester) : null;
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
    const sort = typeof req.query.sort === 'string' ? req.query.sort.trim().toLowerCase() : 'newest';

    if (req.query.semester && (!semester || semester > 12)) {
      return res.status(400).json({ error: 'Semester filter must be between 1 and 12.' });
    }

    const page = parsePositiveInt(req.query.page) || 1;
    const requestedLimit = parsePositiveInt(req.query.limit) || 10;
    const limit = Math.min(requestedLimit, 50);
    const offset = (page - 1) * limit;

    const conditions = [];
    const values = [];

    if (search) {
      values.push(`%${search}%`);
      conditions.push(`(q.title ILIKE $${values.length} OR q.body ILIKE $${values.length})`);
    }

    if (course) {
      values.push(course);
      conditions.push(`LOWER(q.course) = LOWER($${values.length})`);
    }

    if (semester) {
      values.push(semester);
      conditions.push(`q.semester = $${values.length}`);
    }

    if (status === 'unanswered') {
      conditions.push(`NOT EXISTS (SELECT 1 FROM answers a WHERE a.question_id = q.id)`);
    } else if (status === 'solved') {
      conditions.push(`EXISTS (SELECT 1 FROM answers a WHERE a.question_id = q.id AND a.is_best = TRUE)`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderBy =
      sort === 'most_answered'
        ? 'answer_count DESC, q.created_at DESC'
        : 'q.created_at DESC';

    const countQuery = `
      SELECT COUNT(*)::int AS total
      FROM questions q
      ${whereClause}
    `;

    const listValues = [...values, limit, offset];
    const limitParam = `$${values.length + 1}`;
    const offsetParam = `$${values.length + 2}`;

    const listQuery = `
      SELECT
        q.id,
        q.title,
        q.body,
        q.course,
        q.semester,
        q.created_at,
        u.id AS author_id,
        u.name AS author_name,
        COUNT(a.id)::int AS answer_count,
        COALESCE(BOOL_OR(a.is_best), FALSE) AS has_best_answer
      FROM questions q
      JOIN users u ON u.id = q.user_id
      LEFT JOIN answers a ON a.question_id = q.id
      ${whereClause}
      GROUP BY q.id, u.id, u.name
      ORDER BY ${orderBy}
      LIMIT ${limitParam} OFFSET ${offsetParam}
    `;

    const [countResult, listResult] = await Promise.all([
      pool.query(countQuery, values),
      pool.query(listQuery, listValues),
    ]);

    const total = countResult.rows[0].total;

    res.json({
      questions: listResult.rows,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (err) {
    console.error('Fetch questions error:', err);
    res.status(500).json({ error: 'Failed to fetch questions.' });
  }
});

// GET /api/questions/:id - single question + sorted answers
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const questionId = parsePositiveInt(req.params.id);
    if (!questionId) {
      return res.status(400).json({ error: 'Invalid question ID.' });
    }

    const questionResult = await pool.query(
      `SELECT
         q.id,
         q.title,
         q.body,
         q.course,
         q.semester,
         q.created_at,
         u.id AS author_id,
         u.name AS author_name
       FROM questions q
       JOIN users u ON u.id = q.user_id
       WHERE q.id = $1`,
      [questionId]
    );

    const question = questionResult.rows[0];
    if (!question) {
      return res.status(404).json({ error: 'Question not found.' });
    }

    const currentUserId = req.user ? req.user.id : null;

    const answersResult = await pool.query(
      `SELECT
         a.id,
         a.question_id,
         a.body,
         a.is_best,
         a.created_at,
         u.id AS author_id,
         u.name AS author_name,
         COUNT(v.user_id)::int AS vote_count,
         COALESCE(BOOL_OR(v.user_id = $2), FALSE) AS user_has_voted
       FROM answers a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN votes v ON v.answer_id = a.id
       WHERE a.question_id = $1
       GROUP BY a.id, u.id, u.name
       ORDER BY a.is_best DESC, vote_count DESC, a.created_at ASC`,
      [questionId, currentUserId]
    );

    const answerIds = answersResult.rows.map((a) => a.id);
    const commentsByAnswer = {};

    if (answerIds.length > 0) {
      const commentsResult = await pool.query(
        `SELECT
           c.id,
           c.answer_id,
           c.body,
           c.created_at,
           u.id AS author_id,
           u.name AS author_name
         FROM comments c
         JOIN users u ON u.id = c.user_id
         WHERE c.answer_id = ANY($1::int[])
         ORDER BY c.created_at ASC`,
        [answerIds]
      );

      for (const comment of commentsResult.rows) {
        if (!commentsByAnswer[comment.answer_id]) {
          commentsByAnswer[comment.answer_id] = [];
        }
        commentsByAnswer[comment.answer_id].push(comment);
      }
    }

    const answers = answersResult.rows.map((answer) => ({
      ...answer,
      comments: commentsByAnswer[answer.id] || [],
    }));

    res.json({
      question,
      answers,
    });
  } catch (err) {
    console.error('Fetch question detail error:', err);
    res.status(500).json({ error: 'Failed to fetch question details.' });
  }
});

// POST /api/questions - create a question (Protected)
router.post('/', requireAuth, async (req, res) => {
  try {
    const validation = validateQuestionInput(req.body);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }

    const { title, body, course, semester } = validation.data;

    const result = await pool.query(
      `INSERT INTO questions (user_id, title, body, course, semester)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id AS author_id, title, body, course, semester, created_at`,
      [req.user.id, title, body, course, semester]
    );

    res.status(201).json({
      question: {
        ...result.rows[0],
        author_name: req.user.name,
        answer_count: 0,
        has_best_answer: false,
      },
    });
  } catch (err) {
    console.error('Create question error:', err);
    res.status(500).json({ error: 'Failed to create question.' });
  }
});

// PUT /api/questions/:id - edit own question (Protected)
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const questionId = parsePositiveInt(req.params.id);
    if (!questionId) {
      return res.status(400).json({ error: 'Invalid question ID.' });
    }

    const existing = await pool.query('SELECT id, user_id FROM questions WHERE id = $1', [questionId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Question not found.' });
    }
    if (existing.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ error: 'You can only edit your own questions.' });
    }

    const validation = validateQuestionInput(req.body);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }

    const { title, body, course, semester } = validation.data;

    const result = await pool.query(
      `UPDATE questions
       SET title = $1, body = $2, course = $3, semester = $4
       WHERE id = $5
       RETURNING id, user_id AS author_id, title, body, course, semester, created_at`,
      [title, body, course, semester, questionId]
    );

    res.json({ question: result.rows[0] });
  } catch (err) {
    console.error('Update question error:', err);
    res.status(500).json({ error: 'Failed to update question.' });
  }
});

// DELETE /api/questions/:id - delete own question (Protected)
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const questionId = parsePositiveInt(req.params.id);
    if (!questionId) {
      return res.status(400).json({ error: 'Invalid question ID.' });
    }

    const existing = await pool.query('SELECT id, user_id FROM questions WHERE id = $1', [questionId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Question not found.' });
    }
    if (existing.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ error: 'You can only delete your own questions.' });
    }

    await pool.query('DELETE FROM questions WHERE id = $1', [questionId]);
    res.json({ message: 'Question deleted successfully.' });
  } catch (err) {
    console.error('Delete question error:', err);
    res.status(500).json({ error: 'Failed to delete question.' });
  }
});

module.exports = router;