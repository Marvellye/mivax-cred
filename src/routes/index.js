const express = require('express');
const path = require('path');
const router = express.Router();
const authController = require('../controllers/auth_controller');
const coursesController = require('../controllers/courses_controller');
const vimeoController = require('../controllers/vimeo_controller');
const imgController = require('../controllers/img_controller');
const studentController = require('../controllers/student_controller');
const analyticsController = require('../controllers/analytics_controller');
const wrappedController = require('../controllers/wrapped_controller');
const sessionRefresh = require('../middleware/session_refresh');
const { CONNECT_ALLOWED_ORIGINS } = require('../config');

router.get('/', (req, res) => {
  res.send('MivaX API is running!');
});

router.get('/traffic-summary', analyticsController.getSummary);

router.post('/login', authController.login);
router.delete('/login', authController.deleteMySession);
router.delete('/login/:sessionId', authController.deleteMySession);

// --- App Connect (token-based session, no password) ---
router.get('/connect', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/connect.html'));
});
router.get('/connect/config', (req, res) => {
  res.json({ allowedOrigins: CONNECT_ALLOWED_ORIGINS });
});
router.get('/connect/mivax-connect.js', (req, res) => {
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.sendFile(path.join(__dirname, '../public/mivax-connect.js'));
});
router.get('/connect/extension.zip', (req, res) => {
  const { buildZipFromDir } = require('../utils/zip');
  const buffer = buildZipFromDir(path.join(__dirname, '../../extension'));
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="mivax-connect-extension.zip"');
  res.send(buffer);
});
router.get('/connect/cas', authController.casConnect);
router.post('/connect', authController.connect);
router.post('/connect/refresh/:sessionId', authController.refreshConnectedSession);

// --- User & SIS Core Routes ---
router.get('/user/:sessionId', sessionRefresh, studentController.getMe);
router.get('/dashboard/:sessionId', sessionRefresh, studentController.getDashboard);
router.get('/payment-records/:sessionId', sessionRefresh, studentController.getPaymentRecords);
router.get('/notifications/:sessionId', sessionRefresh, studentController.getNotifications);

// --- Specialized Dashboard Data (Broken down for ease of use) ---
router.get('/student/academic-summary/:sessionId', sessionRefresh, studentController.getAcademicSummary);
router.get('/student/academic-levels/:sessionId', sessionRefresh, studentController.getAcademicLevels);
router.get('/student/transcript/:sessionId', sessionRefresh, studentController.getFullTranscript);
router.get('/student/transcript/:level/:sessionId', sessionRefresh, studentController.getTranscript);
router.get('/student/current-courses/:sessionId', sessionRefresh, studentController.getCurrentCourses);
router.get('/student/registration-status/:sessionId', sessionRefresh, studentController.getRegistrationStatus);

// --- Year in review (Spotify-Wrapped style aggregate) ---
router.get('/wrapped/:sessionId', sessionRefresh, wrappedController.getWrapped);

// --- LMS Crawler Routes ---
router.get('/courses/:sessionId', sessionRefresh, coursesController.getCourses);
router.get('/completion/:sessionId', sessionRefresh, coursesController.getCompletion);
router.get('/course/:id/:sessionId', sessionRefresh, coursesController.getCourseDetails);
router.get('/mod/:type/:id/:sessionId', sessionRefresh, coursesController.getModuleDetails);
router.get('/img/:base64url/:sessionId', sessionRefresh, imgController.proxyImg);

// --- Vimeo metadata / transcript (module pages sometimes embed Vimeo videos) ---
router.get('/vimeo/:videoId/meta', vimeoController.getMeta);
router.get('/vimeo/:videoId/transcript', vimeoController.getTranscript);

module.exports = router;
