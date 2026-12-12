const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');
const { createNotification } = require('../utils/notify');

const router = express.Router();

function parsePositiveInt(value) {
    const num = Number(value);
    return Number.isInteger(num) && num > 0 ? num : null;
}

// POST /api/answers/:id/comments - post a follow-up comment on an answer
router.post('/answers/:id/comments', requireAuth, async (req, res) => {
    try {
        const answerId = parsePositiveInt(req.params.id);
        if (!answerId) {
            return res.status(400).json({ error: 'Invalid answer ID.' });
        }

        const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
        if (body.length < 2 || body.length > 500) {
            return res.status(400).json({ error: 'Comment must be between 2 and 500 characters.' });
        }
        const answerExists = await pool.query(
            'SELECT id, user_id, question_id FROM answers WHERE id = $1',
            [answerId]
        );
        if (answerExists.rows.length === 0) {
            return res.status(404).json({ error: 'Answer not found.' });
        }

        const result = await pool.query(
            `INSERT INTO comments (answer_id, user_id, body)
    VALUES ($1, $2, $3)
    RETURNING id, answer_id, user_id AS author_id, body, created_at`,
            [answerId, req.user.id, body]
        );

        const targetAnswer = answerExists.rows[0];
        await createNotification({
            userId: targetAnswer.user_id,
            actorId: req.user.id,
            questionId: targetAnswer.question_id,
            type: 'comment',
            message: `${req.user.name} commented on your answer`,
        });

        res.status(201).json({
            comment: {
                ...result.rows[0],
                author_name: req.user.name,
            },
        });
    } catch (err) {
        console.error('Create comment error:', err);
        res.status(500).json({ error: 'Failed to post comment.' });
    }
});

// DELETE /api/comments/:id - delete own comment
router.delete('/comments/:id', requireAuth, async (req, res) => {
    try {
        const commentId = parsePositiveInt(req.params.id);
        if (!commentId) {
            return res.status(400).json({ error: 'Invalid comment ID.' });
        }

        const existing = await pool.query('SELECT id, user_id FROM comments WHERE id = $1', [commentId]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Comment not found.' });
        }
        if (existing.rows[0].user_id !== req.user.id) {
            return res.status(403).json({ error: 'You can only delete your own comments.' });
        }

        await pool.query('DELETE FROM comments WHERE id = $1', [commentId]);
        res.json({ message: 'Comment deleted successfully.' });
    } catch (err) {
        console.error('Delete comment error:', err);
        res.status(500).json({ error: 'Failed to delete comment.' });
    }
});

module.exports = router;