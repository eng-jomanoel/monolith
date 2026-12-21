CREATE TABLE IF NOT EXISTS weekly_schedule (
  weekday INTEGER PRIMARY KEY CHECK (weekday >= 1 AND weekday <= 7),
  course_code TEXT NOT NULL,
  course_label TEXT NOT NULL
);

INSERT OR IGNORE INTO weekly_schedule (weekday, course_code, course_label) VALUES
  (1, 'CEM/CT024', 'Resistência dos Materiais I'),
  (2, 'CAD/CAREER', 'SOLIDWORKS / Job Applications'),
  (3, 'CEM/CT031', 'Mecânica dos Fluidos I'),
  (4, 'CEM/CT032', 'Processos de Conformação Mecânica'),
  (5, 'MOCK', 'Rotating Timed Mock Exam'),
  (6, 'BUFFER', 'Buffer Day'),
  (7, 'RESET', 'Confirm next week''s 3 problem pointers');
