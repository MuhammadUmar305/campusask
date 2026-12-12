const jwt = require('jsonwebtoken');

function extractUserFromHeader(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.split(' ')[1];
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  return {
    id: decoded.id,
    name: decoded.name,
    email: decoded.email,
  };
}

function requireAuth(req, res, next) {
  try {
    const user = extractUserFromHeader(req.headers.authorization);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

function optionalAuth(req, res, next) {
  try {
    req.user = extractUserFromHeader(req.headers.authorization);
  } catch (err) {
    req.user = null;
  }
  next();
}

module.exports = { requireAuth, optionalAuth };