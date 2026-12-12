const pool = require('../config/db');

async function createNotification({ userId, actorId, questionId, type, message }) {
  // Apne hi action par khud ko notification nahi bhejni
  if (!userId || userId === actorId) {
    return;
  }

  try {
    await pool.query(
      `INSERT INTO notifications (user_id, actor_id, question_id, type, message)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, actorId, questionId, type, message]
    );
  } catch (err) {
    // Notification fail hone par main request (answer/comment) fail nahi honi chahiye
    console.error('Notification insert failed:', err.message);
  }
}

module.exports = { createNotification };