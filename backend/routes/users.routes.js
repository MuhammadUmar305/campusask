const express = require('express');
const pool = require('../config/db');

const router = express.Router();

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

// Reputation formula: Question (+2), Answer (+5), Upvote received (+10), Best Answer (+20)
const REPUTATION_CTES = `
  WITH question_stats AS (
    SELECT user_id, COUNT(*)::int AS question_count
    FROM questions
    GROUP BY user_id
  ),
  answer_stats AS (
    SELECT
      user_id,
      COUNT(*)::int AS answer_count,
      COUNT(*) FILTER (WHERE is_best)::int AS best_answer_count
    FROM answers
    GROUP BY user_id
  ),
  vote_stats AS (
    SELECT a.user_id, COUNT(*)::int AS vote_count
    FROM votes v
    JOIN answers a ON a.id = v.answer_id
    GROUP BY a.user_id
  )
`;

// GET /api/users/leaderboard - Top 10 Campus Helpers
router.get('/leaderboard', async (req, res) => {
  try {
    const requestedLimit = parsePositiveInt(req.query.limit) || 10;
    const limit = Math.min(requestedLimit, 25);

    const result = await pool.query(
      `
      ${REPUTATION_CTES}
      SELECT
        u.id,
        u.name,
        u.created_at,
        COALESCE(qs.question_count, 0) AS question_count,
        COALESCE(ast.answer_count, 0) AS answer_count,
        COALESCE(ast.best_answer_count, 0) AS best_answer_count,
        COALESCE(vs.vote_count, 0) AS vote_count,
        (
          COALESCE(qs.question_count, 0) * 2 +
          COALESCE(ast.answer_count, 0) * 5 +
          COALESCE(vs.vote_count, 0) * 10 +
          COALESCE(ast.best_answer_count, 0) * 20
        )::int AS reputation
      FROM users u
      LEFT JOIN question_stats qs ON qs.user_id = u.id
      LEFT JOIN answer_stats ast ON ast.user_id = u.id
      LEFT JOIN vote_stats vs ON vs.user_id = u.id
      ORDER BY reputation DESC, best_answer_count DESC, answer_count DESC, u.id ASC
      LIMIT $1
      `,
      [limit]
    );

    res.json({ leaderboard: result.rows });
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Failed to load leaderboard.' });
  }
});

// GET /api/users/:id - Public student profile, stats & recent activity
router.get('/:id', async (req, res) => {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      return res.status(400).json({ error: 'Invalid user ID.' });
    }

    const userStatsQuery = `
      ${REPUTATION_CTES}
      SELECT
        u.id,
        u.name,
        u.created_at,
        COALESCE(qs.question_count, 0) AS question_count,
        COALESCE(ast.answer_count, 0) AS answer_count,
        COALESCE(ast.best_answer_count, 0) AS best_answer_count,
        COALESCE(vs.vote_count, 0) AS vote_count,
        (
          COALESCE(qs.question_count, 0) * 2 +
          COALESCE(ast.answer_count, 0) * 5 +
          COALESCE(vs.vote_count, 0) * 10 +
          COALESCE(ast.best_answer_count, 0) * 20
        )::int AS reputation
      FROM users u
      LEFT JOIN question_stats qs ON qs.user_id = u.id
      LEFT JOIN answer_stats ast ON ast.user_id = u.id
      LEFT JOIN vote_stats vs ON vs.user_id = u.id
      WHERE u.id = $1
    `;

    const recentQuestionsQuery = `
      SELECT id, title, course, semester, created_at
      FROM questions
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 10
    `;

    const recentAnswersQuery = `
      SELECT
        a.id,
        a.question_id,
        a.body,
        a.is_best,
        a.created_at,
        q.title AS question_title,
        q.course,
        COUNT(v.user_id)::int AS vote_count
      FROM answers a
      JOIN questions q ON q.id = a.question_id
      LEFT JOIN votes v ON v.answer_id = a.id
      WHERE a.user_id = $1
      GROUP BY a.id, q.title, q.course
      ORDER BY a.created_at DESC
      LIMIT 10
    `;

    const [profileRes, questionsRes, answersRes] = await Promise.all([
      pool.query(userStatsQuery, [userId]),
      pool.query(recentQuestionsQuery, [userId]),
      pool.query(recentAnswersQuery, [userId]),
    ]);

    const profile = profileRes.rows[0];
    if (!profile) {
      return res.status(404).json({ error: 'User not found.' });
    }

    res.json({
      profile,
      recent_questions: questionsRes.rows,
      recent_answers: answersRes.rows,
    });
  } catch (err) {
    console.error('Fetch user profile error:', err);
    res.status(500).json({ error: 'Failed to fetch user profile.' });
  }
});

module.exports = router;