CREATE TABLE IF NOT EXISTS sessions (
  date TEXT PRIMARY KEY,
  course TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  target_minutes INTEGER NOT NULL,
  actual_minutes INTEGER DEFAULT 0,
  report_syntax TEXT DEFAULT 'typst',
  report_text TEXT DEFAULT '',
  attached_images TEXT DEFAULT '[]',
  next_problem_pointer TEXT DEFAULT '',
  ai_verdict TEXT DEFAULT 'NOT_RUN',
  ai_feedback TEXT DEFAULT '',
  deadline_triggered INTEGER DEFAULT 0,
  bypass_used INTEGER DEFAULT 0
);
