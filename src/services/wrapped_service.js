const sis = require('./sis_service');
const crawlerService = require('./crawler_service');

// ---------- helpers ----------

const yearOf = (d) => {
  if (!d) return null;
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? null : t.getUTCFullYear();
};

const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const prefixOf = (code) => {
  // "MIVA-SEN 403" -> "SEN", "CSC 401" -> "CSC"
  const cleaned = String(code || '').toUpperCase().replace(/^MIVA[-_ ]*/, '');
  const m = cleaned.match(/^[A-Z]+/);
  return m ? m[0] : 'OTHER';
};

const round2 = (n) => Math.round(n * 100) / 100;

/** A semester belongs to the year when it starts in it, or spends most of its run in it. */
function semesterBelongs(sem, year) {
  const s = yearOf(sem.semester_start_date);
  const e = yearOf(sem.semester_end_date);
  if (s === null) return false;
  if (s === year) return true;
  if (s < year && e != null && e >= year) {
    const start = new Date(sem.semester_start_date).getTime();
    const end = new Date(sem.semester_end_date).getTime();
    const total = end - start;
    if (total <= 0) return false;
    const yStart = Date.UTC(year, 0, 1);
    const yEnd = Date.UTC(year + 1, 0, 1);
    const overlap = Math.min(end, yEnd) - Math.max(start, yStart);
    return overlap / total > 0.5;
  }
  return false;
}

/**
 * A returning student can carry two rows for the same level/term (cohort switch).
 * Keep one row per level+type, preferring the one with actual courses.
 */
function dedupeSemesters(list) {
  const best = new Map();
  for (const sem of list) {
    const key = `${sem.level}|${sem.type}`;
    const prev = best.get(key);
    if (!prev || (sem.courses || []).length > (prev.courses || []).length) best.set(key, sem);
  }
  return [...best.values()];
}


const isGraded = (c) =>
  c.status === 'COMPLETED' && Number(c.score) > 0 && Number(c.grade_point) > 0;

/**
 * Chronological running CGPA built from transcript rows. Verified to reproduce
 * summary.overall_cgpa on live data, so it can be sliced by year.
 */
function buildCgpaTimeline(dashboard) {
  const semesters = [];
  for (const level of dashboard.programme_level_enrollment || []) {
    for (const sem of level.semesters || []) {
      const graded = (sem.courses || []).filter(isGraded);
      semesters.push({
        level: level.level,
        name: sem.semester_name,
        type: sem.semester_type,
        start: sem.semester_start_date,
        end: sem.semester_end_date,
        gpa: Number(sem.gpa) || 0,
        gradePoints: graded.reduce((a, c) => a + Number(c.grade_point || 0), 0),
        units: graded.reduce((a, c) => a + Number(c.credit_unit || 0), 0)
      });
    }
  }
  semesters.sort((a, b) => new Date(a.start || 0) - new Date(b.start || 0));

  let gp = 0;
  let units = 0;
  for (const sem of semesters) {
    gp += sem.gradePoints;
    units += sem.units;
    sem.cgpaAfter = units > 0 ? round2(gp / units) : 0;
  }
  return semesters;
}

/** Rule-based archetype. Classification only, so it never invents a number. */
function buildPersonality(gradedCourses, semesters) {
  if (!gradedCourses.length) {
    return {
      archetype: 'The Fresh Start',
      reason: 'No graded courses in this window yet, so the story is still unwritten.',
      traits: []
    };
  }

  const total = gradedCourses.length;
  const aCount = gradedCourses.filter((c) => String(c.symbol || '').toUpperCase().startsWith('A')).length;
  const aRatio = aCount / total;
  const families = new Set(gradedCourses.map((c) => prefixOf(c.course_code)));
  const sortedSem = [...semesters].sort((a, b) => new Date(a.start || 0) - new Date(b.start || 0));
  const gpas = sortedSem.map((s) => s.gpa).filter((g) => g > 0);
  const spread = gpas.length > 1 ? Math.max(...gpas) - Math.min(...gpas) : 0;
  const firstGpa = gpas[0];
  const lastGpa = gpas[gpas.length - 1];
  const avg = gradedCourses.reduce((a, c) => a + Number(c.score), 0) / total;

  const traits = [
    `${aCount} of ${total} grades were A`,
    `${families.size} subject ${families.size === 1 ? 'family' : 'families'} covered`,
    `average score ${avg.toFixed(1)}`
  ];

  if (aRatio >= 0.7) {
    return {
      archetype: 'The Distinction Machine',
      reason: `${aCount} of your ${total} grades were A. That is ${Math.round(aRatio * 100)}% of everything you touched.`,
      traits
    };
  }
  if (gpas.length > 1 && lastGpa - firstGpa >= 0.3) {
    return {
      archetype: 'The Closer',
      reason: `You finished stronger than you started: ${firstGpa.toFixed(2)} GPA opening, ${lastGpa.toFixed(2)} closing.`,
      traits
    };
  }
  if (gpas.length > 1 && spread <= 0.25) {
    return {
      archetype: 'The Steady Hand',
      reason: `Your semester GPAs stayed within ${spread.toFixed(2)} of each other. No cliffs, no drama.`,
      traits
    };
  }
  if (families.size >= 5) {
    return {
      archetype: 'The Explorer',
      reason: `You took graded courses across ${families.size} subject families this window.`,
      traits
    };
  }
  if (avg >= 80) {
    return {
      archetype: 'The Quiet Achiever',
      reason: `Average score of ${avg.toFixed(1)} without a single grade below your own bar.`,
      traits
    };
  }
  return {
    archetype: 'The Grinder',
    reason: `${total} graded courses cleared at an average of ${avg.toFixed(1)}.`,
    traits
  };
}

// ---------- main aggregation ----------

async function buildWrapped(sessionId, { year, includeLms = true } = {}) {
  const targetYear = Number(year) || new Date().getUTCFullYear();

  const [dashboard, me, payments, notifications] = await Promise.all([
    sis.getDashboard(sessionId),
    sis.getMe(sessionId).catch(() => null),
    sis.getPayments(sessionId).catch(() => null),
    sis.getNotifications(sessionId).catch(() => null)
  ]);

  const student = dashboard.student || {};
  const summary = dashboard.summary || {};
  const timeline = buildCgpaTimeline(dashboard);

  // --- year scoping over SIS ---
  const collected = [];
  for (const level of dashboard.programme_level_enrollment || []) {
    for (const sem of level.semesters || []) {
      if (!semesterBelongs(sem, targetYear)) continue;
      collected.push({
        level: level.level,
        name: sem.semester_name,
        type: sem.semester_type,
        start: sem.semester_start_date,
        end: sem.semester_end_date,
        gpa: round2(Number(sem.gpa) || 0),
        status: sem.semester_status,
        courses: sem.courses || []
      });
    }
  }
  const yearSemesters = dedupeSemesters(collected).sort(
    (a, b) => new Date(a.start || 0) - new Date(b.start || 0)
  );

  const yearCourses = yearSemesters.flatMap((s) =>
    (s.courses || []).map((c) => ({ ...c, semester_name: s.name, level: s.level }))
  );
  const graded = yearCourses.filter(isGraded);

  // A cohort switch can leave a stray lower-level semester row carrying a resit.
  // Keep its grades in the year totals, but do not draw it on the level chart.
  const levelCounts = yearSemesters.reduce((acc, s) => {
    acc[s.level] = (acc[s.level] || 0) + (s.courses || []).length;
    return acc;
  }, {});
  const primaryLevel = Object.entries(levelCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const primarySemesters = yearSemesters.filter((s) => s.level === primaryLevel);
  const carryoverSemesters = yearSemesters.filter((s) => s.level !== primaryLevel);

  const ytd = {
    courses: yearCourses.length,
    graded_courses: graded.length,
    units: graded.reduce((a, c) => a + Number(c.credit_unit || 0), 0),
    grade_points: graded.reduce((a, c) => a + Number(c.grade_point || 0), 0),
    a_count: graded.filter((c) => String(c.symbol || '').toUpperCase().startsWith('A')).length,
    average_score: graded.length
      ? round2(graded.reduce((a, c) => a + Number(c.score), 0) / graded.length)
      : null
  };

  const semestersBefore = timeline.filter((s) => yearOf(s.end || s.start) < targetYear);
  const semestersThrough = timeline.filter((s) => yearOf(s.end || s.start) <= targetYear);
  const cgpaAt = (list) => {
    const gp = list.reduce((a, s) => a + s.gradePoints, 0);
    const u = list.reduce((a, s) => a + s.units, 0);
    return u > 0 ? round2(gp / u) : 0;
  };

  const ranked = [...graded].sort((a, b) => Number(b.score) - Number(a.score));
  const topCourses = ranked.slice(0, 5).map((c) => ({
    code: c.course_code,
    name: c.course_name,
    score: c.score,
    symbol: c.symbol,
    unit: c.credit_unit,
    result: c.result
  }));
  const hardest = ranked.length ? ranked[ranked.length - 1] : null;

  // --- money, scoped to the year ---
  const paidRows = (payments && Array.isArray(payments.paid)) ? payments.paid : [];
  const yearPayments = paidRows.filter((p) => {
    const y = yearOf(p.date_paid) || yearOf(p.created_at);
    return y === targetYear;
  });
  const money = {
    currency: yearPayments[0]?.currency || paidRows[0]?.currency || 'NGN',
    total: yearPayments.reduce((a, p) => a + Number(p.amount || 0), 0),
    count: yearPayments.length,
    installments: yearPayments.map((p) => ({
      name: p.installment_name,
      amount: Number(p.amount || 0),
      date: p.date_paid,
      method: p.payment_method
    })),
    owed: ((payments && payments.owed_records) || []).length,
    lifetime_paid: paidRows.reduce((a, p) => a + Number(p.amount || 0), 0),
    lifetime_count: paidRows.length
  };

  // --- notifications, scoped to the year ---
  const notifRows = (notifications && Array.isArray(notifications.data)) ? notifications.data : [];
  const yearNotifs = notifRows.filter((n) => yearOf(n.created_at) === targetYear);
  const notif = {
    total: yearNotifs.length,
    unread: yearNotifs.filter((n) => !n.is_read).length
  };

  // --- LMS, linked to the year by course code ---
  let lms = null;
  if (includeLms) {
    try {
      const courses = await crawlerService.fetchCoursesViaAjax(sessionId);
      const yearCodes = new Set(yearCourses.map((c) => normCode(c.course_code)).filter(Boolean));
      const linked = courses
        .filter((c) => yearCodes.has(normCode(c.shortname)) || yearOf(new Date((c.startdate || 0) * 1000).toISOString()) === targetYear)
        .map((c) => ({
          id: c.id,
          code: c.shortname,
          name: c.fullname,
          progressPercent: c.progressPercent,
          activity: c.activity,
          instructor: c.instructor,
          lastAccess: c.lastAccess
        }));

      const sum = (list, pick) => list.reduce((a, c) => a + (pick(c) || 0), 0);
      const withTracking = courses.filter((c) => c.activity);

      lms = {
        enrolled: courses.length,
        touched: courses.filter((c) => c.lastAccess).length,
        activities_completed: sum(withTracking, (c) => c.activity.completed),
        activities_total: sum(withTracking, (c) => c.activity.total),
        courses: linked,
        year_courses: linked.length,
        year_activities_completed: sum(linked, (c) => (c.activity ? c.activity.completed : 0)),
        year_activities_total: sum(linked, (c) => (c.activity ? c.activity.total : 0))
      };
    } catch (err) {
      // The SIS half of the payload is still valid, so degrade instead of failing the
      // whole request. `code` tells integrators to re-login for the LMS block.
      lms = {
        error: err.name === 'SessionExpiredError' ? 'lms_session_expired' : 'lms_unavailable',
        message: err.message,
        hint: err.name === 'SessionExpiredError'
          ? 'Moodle session expired. POST /login again for a fresh sessionId.'
          : 'Moodle crawl failed. Retry, or request with lms=false for SIS-only data.'
      };
    }
  }

  const unitsRequired = Number((summary.course_unit_summary || {}).minimum_unit_required || 0);
  const unitsCompleted = Number((summary.course_unit_summary || {}).completed_unit || 0);

  // live dashboards often leave student.academic_time_period_name empty; the
  // programme_level_enrollment row always carries the cohort name.
  const yearLevel = yearSemesters[0]?.level;
  const levelRow =
    (dashboard.programme_level_enrollment || []).find((l) => l.level === yearLevel) ||
    (dashboard.programme_level_enrollment || [])[0] ||
    {};

  return {
    year: targetYear,
    student: {
      name: student.full_name || [me?.biography?.first_name, me?.biography?.last_name].filter(Boolean).join(' '),
      matric_no: student.matric_no || null,
      programme: student.programme_name || null,
      faculty: student.faculty || null,
      level: yearLevel || levelRow.level || null,
      cohort: student.academic_time_period_name || levelRow.academic_time_period_name || null,
      photo: student.profile || me?.display_picture || null,
      date_of_birth: me?.biography?.date_of_birth || null
    },
    academics: {
      cgpa: summary.overall_cgpa != null ? round2(summary.overall_cgpa) : null,
      degree: summary.degree || null,
      cgpa_start_of_year: cgpaAt(semestersBefore),
      cgpa_end_of_year: cgpaAt(semestersThrough),
      ytd,
      semesters: primarySemesters.map((s) => ({
        name: s.name,
        level: s.level,
        gpa: s.gpa,
        status: s.status,
        start: s.start,
        end: s.end,
        courses: (s.courses || []).length
      })),
      carryover_semesters: carryoverSemesters.map((s) => ({
        name: s.name,
        level: s.level,
        gpa: s.gpa,
        courses: (s.courses || []).map((c) => c.course_code)
      })),
      top_courses: topCourses,
      hardest_course: hardest
        ? { code: hardest.course_code, name: hardest.course_name, score: hardest.score, unit: hardest.credit_unit }
        : null,
      units_completed_total: unitsCompleted,
      units_required: unitsRequired,
      units_remaining: Math.max(0, unitsRequired - unitsCompleted),
      personality: buildPersonality(graded, yearSemesters)
    },
    money,
    notifications: notif,
    lms,
    generated_at: new Date().toISOString()
  };
}

module.exports = { buildWrapped, buildCgpaTimeline, buildPersonality };
