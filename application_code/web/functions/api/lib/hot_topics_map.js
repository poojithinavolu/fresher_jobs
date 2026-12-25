// Modular Skill -> Job Role -> Actionable Interview Subtopics knowledge map.
// Combined dynamically with REAL scraped job counts & co-occurring skills from latest_jobs.json.

const SKILL_ROLE_SUBTOPICS = {
  python: {
    "Backend Development": ["Decorators, Generators & Context Managers", "REST APIs (FastAPI / Flask / Django)", "Authentication (JWT / OAuth)", "ORM, Migrations & SQL Integration", "Async/Await & Concurrency", "Unit Testing (pytest)"],
    "Data Science & Analytics": ["Pandas (DataFrames, GroupBy, Merge)", "NumPy Vectorization & Broadcasting", "Data Cleaning & Missing Value Handling", "Exploratory Data Analysis (EDA)", "Matplotlib / Seaborn Visualization", "Statistical Analysis (SciPy)"],
    "AI & Machine Learning": ["scikit-learn Pipelines & Cross-Validation", "Feature Engineering & Encoding", "PyTorch / TensorFlow Fundamentals", "Model Evaluation Metrics (F1, ROC-AUC)", "NLP & Embeddings Basics"],
    "Core & Automation": ["OOP (Classes, Inheritance, Magic Methods)", "Exception Handling & Custom Errors", "File I/O, JSON & CSV Processing", "List/Dict Comprehensions & Lambda", "Selenium / Scripting Automation", "Regex & String Parsing"],
  },
  excel: {
    "Data & Business Analyst": ["VLOOKUP / XLOOKUP / INDEX-MATCH", "Pivot Tables, Slicers & Grouping", "SUMIFS / COUNTIFS / AVERAGEIFS", "Conditional Formatting & Rules", "Data Cleaning (TRIM, TEXTSPLIT, Dedupe)", "Charts & KPI Dashboards"],
    "Financial Analytics & Modeling": ["NPV, IRR, PMT & Loan Schedules", "3-Statement Basics (P&L, Balance Sheet)", "Horizontal / Vertical & Ratio Analysis", "What-If, Goal Seek & Data Tables", "Dynamic Dropdowns & Data Validation"],
    "Operations & Automation": ["Power Query (ETL & Merging Tables)", "Macros & Basic VBA Automation", "Date/Text Formulas & Error Handling (IFERROR)"],
  },
  sql: {
    "Data & Business Analyst": ["INNER / LEFT / RIGHT / FULL Joins", "GROUP BY, HAVING & Aggregations", "Window Functions (ROW_NUMBER, RANK, LAG/LEAD)", "CTEs (WITH) & Subqueries", "CASE WHEN & Conditional Metrics", "Date/Time Functions & Cohort Queries"],
    "Backend / Database Engineering": ["Indexes, Query Plans & Optimization", "Normalization (1NF–3NF) & Keys", "Transactions, ACID & Isolation Levels", "Views, Stored Procedures & Triggers", "Handling Duplicates & Upserts"],
  },
  "power bi": {
    "BI & Reporting Analyst": ["Power Query ETL & Data Shaping", "Star vs Snowflake Schema Modeling", "Table Relationships & Cross-Filtering", "Basic DAX (SUM, COUNT, DISTINCTCOUNT)", "Intermediate DAX (CALCULATE, FILTER, ALL)", "Time Intelligence (YTD, SAMEPERIODLASTYEAR, YoY)", "Interactive Dashboards, Slicers & Drill-throughs"],
  },
  tableau: {
    "BI & Data Visualization": ["Dimensions vs Measures & Discrete/Continuous", "Calculated Fields & Parameters", "LOD Expressions (FIXED, INCLUDE, EXCLUDE)", "Joins, Blends & Relationships", "Interactive Filters, Actions & Dashboards", "Dual Axis Charts, Maps & Storytelling"],
  },
  javascript: {
    "Frontend Development": ["ES6+ (let/const, Arrow, Destructuring, Spread)", "DOM Manipulation & Event Delegation", "Promises, Async/Await & Fetch API", "Closures, Hoisting & Scope Chain", "Array Methods (map, filter, reduce)", "LocalStorage, Forms & Validation"],
    "Backend (Node.js)": ["Event Loop & Non-Blocking I/O", "Express Routing & Middleware", "REST API Design & Error Handling", "JWT Auth & Password Hashing"],
  },
  react: {
    "Frontend Engineer": ["Components, JSX & Props", "useState, useEffect & Custom Hooks", "Controlled Forms & Validation", "React Router & Protected Routes", "API Integration & Loading/Error States", "Context API / State Management & Performance (memo)"],
  },
  java: {
    "Backend / Enterprise": ["Core OOP (Polymorphism, Abstraction, Interfaces)", "Collections Framework (List, Set, Map)", "Exception Handling & Custom Exceptions", "Multithreading & Concurrency Basics", "Streams API & Lambdas (Java 8+)", "Spring Boot REST APIs & JPA/Hibernate"],
    "Coding Interviews / DSA": ["Arrays, Strings & Hashing", "Linked Lists, Stacks & Queues", "Recursion, Sorting & Searching", "JVM Memory (Stack vs Heap, GC)"],
  },
  "node.js": {
    "Backend Development": ["Event Loop & Async Streams", "Express.js REST APIs & Middleware", "Authentication (JWT, bcrypt)", "MongoDB / SQL Integration", "Environment Config, Validation & Error Handling"],
  },
  aws: {
    "Cloud & DevOps": ["EC2, VPC, Security Groups & IAM Roles", "S3 Storage, Lifecycle & Static Hosting", "Lambda & API Gateway (Serverless)", "RDS / DynamoDB Basics", "CloudWatch Monitoring & CI/CD Basics"],
  },
  "machine learning": {
    "ML / AI Engineer": ["Supervised vs Unsupervised Learning", "Train/Test Split, CV & Overfitting", "Regression, Classification & Clustering", "Feature Scaling, Encoding & Selection", "Evaluation Metrics (Precision, Recall, F1, AUC)", "Model Deployment (FastAPI / Pickle)"],
  },
};

export function buildHotTopicDetail(skillName, jobs) {
  const target = String(skillName || "").trim();
  const targetLow = target.toLowerCase();

  // Filter jobs that mention this skill in required_skills or title or tech_category
  const matching = (jobs || []).filter((j) => {
    const hay = `${j.required_skills || ""} ${j.title || ""} ${j.tech_category || ""}`.toLowerCase();
    if (targetLow === "c") return /\bc\b/.test(hay);
    return hay.includes(targetLow);
  });

  // Group matching jobs by tech_category to show real demand per role
  const roleMap = new Map();
  const globalCoSkills = new Map();
  const companies = new Set();

  for (const j of matching) {
    const role = String(j.tech_category || "General Tech").trim();
    if (j.company && companies.size < 8) companies.add(j.company);
    if (!roleMap.has(role)) roleMap.set(role, { role, count: 0, coSkills: new Map(), companies: new Set() });
    const grp = roleMap.get(role);
    grp.count++;
    if (j.company && grp.companies.size < 4) grp.companies.add(j.company);

    const parts = String(j.required_skills || "").split(/[,;|/•\n]+/);
    for (const p of parts) {
      const cleaned = p.trim();
      if (!cleaned || cleaned.length < 2 || cleaned.length > 32) continue;
      if (cleaned.toLowerCase() === targetLow) continue;
      grp.coSkills.set(cleaned, (grp.coSkills.get(cleaned) || 0) + 1);
      globalCoSkills.set(cleaned, (globalCoSkills.get(cleaned) || 0) + 1);
    }
  }

  const curated = SKILL_ROLE_SUBTOPICS[targetLow] || null;
  const roleBreakdowns = [];

  if (curated) {
    const realRoles = [...roleMap.values()].sort((a, b) => b.count - a.count);
    const fallbackCo = [...globalCoSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map((x) => x[0]);
    for (const [roleLabel, subtopics] of Object.entries(curated)) {
      const rl = roleLabel.toLowerCase();
      // Find best matching real job category counts (no artificial fallback to total)
      const matchedReal = realRoles.filter((r) => {
        const cr = r.role.toLowerCase();
        if (rl.includes("data") || rl.includes("bi")) return /data|analyst|bi|analytics/.test(cr);
        if (rl.includes("ml") || rl.includes("ai")) return /ai|ml|data science|machine/.test(cr);
        if (rl.includes("backend") || rl.includes("enterprise")) return /backend|java|python|software|full|web/.test(cr);
        if (rl.includes("frontend")) return /front|web|react|full/.test(cr);
        if (rl.includes("cloud")) return /cloud|devops|aws/.test(cr);
        if (rl.includes("financ")) return /financ|business|analyst/.test(cr);
        if (rl.includes("core") || rl.includes("automation")) return /automat|qa|test|script|sde|software|dev/.test(cr);
        return true;
      });
      const estCount = matchedReal.reduce((acc, r) => acc + r.count, 0);
      const roleCo = [...new Set(matchedReal.flatMap((r) => [...r.coSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map((x) => x[0])))].slice(0, 6);
      roleBreakdowns.push({
        role: roleLabel,
        job_count: estCount,
        co_skills: roleCo.length ? roleCo : fallbackCo,
        subtopics,
      });
    }
  } else {
    // Dynamic role breakdown purely from scraped jobs
    for (const grp of [...roleMap.values()].sort((a, b) => b.count - a.count).slice(0, 5)) {
      const coTop = [...grp.coSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
      roleBreakdowns.push({
        role: grp.role,
        job_count: grp.count,
        co_skills: coTop,
        subtopics: coTop.length ? coTop.map((s) => `${target} with ${s}`) : [`Core ${target} Fundamentals`, `${target} Hands-On Project`, `${target} Interview Questions`],
      });
    }
  }

  return {
    skill: target,
    matching_jobs: matching.length,
    companies: [...companies].slice(0, 6),
    top_co_skills: [...globalCoSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })),
    roles: roleBreakdowns,
  };
}
