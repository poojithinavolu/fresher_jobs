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
  html: {
    "Frontend / Web Developer": ["Semantic HTML5 Elements (header, nav, main, section, article)", "Forms, Input Types & Native Validation", "Accessibility (ARIA roles, alt text, keyboard nav)", "Tables, Lists & Media Embeds (video, audio, picture)", "Meta Tags, SEO & Open Graph", "Canvas, SVG & Web Storage Basics"],
  },
  css: {
    "Frontend / Web Developer": ["Box Model, Positioning & Stacking Context (z-index)", "Flexbox & CSS Grid Layouts", "Responsive Design & Media Queries (Mobile-First)", "Selectors, Specificity & Cascade", "CSS Variables, Transitions & Keyframe Animations", "BEM Naming & Utility Frameworks (Tailwind)"],
  },
  "rest apis": {
    "Backend / Full Stack Engineer": ["HTTP Methods (GET, POST, PUT, PATCH, DELETE) & Idempotency", "Status Codes (200, 201, 204, 400, 401, 403, 404, 409, 500)", "REST Resource Naming, Versioning & Pagination", "JSON Request/Response Validation & Error Contracts", "Authentication & Authorization (JWT, OAuth 2.0, API Keys)", "CORS, Rate Limiting, Caching (ETag) & OpenAPI/Swagger"],
  },
  git: {
    "Software & DevOps": ["Init, Clone, Stage, Commit, Push & Pull Workflow", "Branching, Merging & Resolving Merge Conflicts", "Rebase vs Merge & Cherry-Pick", "Stash, Reset, Revert & Reflog Recovery", "Pull Requests, Code Reviews & Branch Protection", ".gitignore & Tagging Releases"],
  },
  "c++": {
    "Systems & Software Engineer": ["Pointers, References & Dynamic Memory (new/delete)", "Smart Pointers (unique_ptr, shared_ptr, RAII)", "OOP, Virtual Functions & Polymorphism", "STL Containers (vector, map, unordered_map, set) & Iterators", "Move Semantics, lvalues/rvalues & Lambda Expressions", "Templates & Time/Space Complexity"],
  },
  "c# / .net": {
    "Backend / Enterprise (.NET)": ["C# OOP, Interfaces, Abstract Classes & Generics", "LINQ Queries & Lambda Expressions", "Async/Await & Task Parallel Library", "ASP.NET Core Web API, Middleware & Dependency Injection", "Entity Framework Core (Migrations, Tracking, Queries)", "Exception Handling, Logging & Unit Testing (xUnit)"],
  },
  mysql: {
    "Data & Backend Engineer": ["Joins (INNER, LEFT, RIGHT), Subqueries & CTEs", "GROUP BY, HAVING & Aggregate Functions", "Indexes (B-Tree, Composite), EXPLAIN & Query Tuning", "Primary/Foreign Keys, Constraints & Normalization", "Transactions, ACID & Isolation Levels", "Window Functions (ROW_NUMBER, RANK, LAG/LEAD)"],
  },
  linux: {
    "Cloud / DevOps & Backend": ["Filesystem Hierarchy & File Commands (ls, cp, mv, find, grep)", "Permissions & Ownership (chmod, chown, sudo)", "Process & Resource Monitoring (ps, top, htop, kill, df, free)", "Networking (curl, ss/netstat, ping, ssh, scp)", "Shell Scripting (bash loops, pipes, redirects, cron)", "Systemd Services, Logs (journalctl) & Package Managers"],
  },
  "ai / genai": {
    "AI / GenAI Engineer": ["LLM Fundamentals, Tokens, Context Window & Temperature", "Prompt Engineering (Few-Shot, Chain-of-Thought, Structured JSON)", "RAG Architecture (Chunking, Embeddings, Vector Search)", "Tool / Function Calling & Agent Workflows", "Evaluation, Hallucination Mitigation & Guardrails", "Fine-Tuning vs RAG & API Cost/Latency Optimization"],
  },
};

const SKILL_ALIASES = {
  "microsoft excel": "excel",
  "ms excel": "excel",
  "rest api": "rest apis",
  "restful api": "rest apis",
  "c#": "c# / .net",
  ".net": "c# / .net",
  "genai": "ai / genai",
  "generative ai": "ai / genai",
};

function cleanCoSkillToken(raw) {
  let s = String(raw || "").trim().replace(/^[-•*]+\s*/, "");
  if (!s || s.length < 2 || s.length > 34) return "";
  if (/^(ci|cd)$/i.test(s)) return "CI/CD";
  return s;
}

export function getSampleSubtopics(skillName, max = 3) {
  const low = String(skillName || "").trim().toLowerCase();
  const key = SKILL_ALIASES[low] || low;
  const curated = SKILL_ROLE_SUBTOPICS[key];
  if (!curated) return [];
  const roleLists = Object.values(curated).filter((arr) => Array.isArray(arr) && arr.length > 0);
  const picks = [];
  let idx = 0;
  while (picks.length < max && roleLists.some((arr) => idx < arr.length)) {
    for (const arr of roleLists) {
      if (picks.length >= max) break;
      if (idx < arr.length) {
        const short = String(arr[idx]).replace(/\s*\([^)]*\)/g, "").trim();
        if (short && !picks.includes(short)) picks.push(short);
      }
    }
    idx++;
  }
  return picks;
}

export function buildHotTopicDetail(skillName, jobs) {
  const target = String(skillName || "").trim();
  const targetLow = target.toLowerCase();
  const curatedKey = SKILL_ALIASES[targetLow] || targetLow;

  // Filter jobs that mention this skill in required_skills or title or tech_category
  const matching = (jobs || []).filter((j) => {
    const hay = `${j.required_skills || ""} ${j.title || ""} ${j.tech_category || ""}`.toLowerCase();
    if (targetLow === "c") return /\bc\b/.test(hay);
    if (curatedKey === "c# / .net") return /c#|\.net|dotnet/.test(hay);
    if (curatedKey === "ai / genai") return /genai|generative ai|llm|\brag\b|\bai\b/.test(hay);
    if (curatedKey === "rest apis") return /rest\s*api|restful/.test(hay);
    return hay.includes(targetLow) || (curatedKey !== targetLow && hay.includes(curatedKey));
  });

  // Group matching jobs by tech_category to show real demand per role
  const roleMap = new Map();
  const globalCoSkills = new Map();
  const companiesByLower = new Map();

  for (const j of matching) {
    const role = String(j.tech_category || "General Tech").trim();
    const comp = String(j.company || "").trim();
    if (comp && companiesByLower.size < 10 && !companiesByLower.has(comp.toLowerCase())) {
      companiesByLower.set(comp.toLowerCase(), comp);
    }
    if (!roleMap.has(role)) roleMap.set(role, { role, count: 0, coSkills: new Map(), companies: new Set() });
    const grp = roleMap.get(role);
    grp.count++;
    if (comp && grp.companies.size < 5) grp.companies.add(comp);

    // Protect CI/CD and C#/.NET before splitting delimiters
    const protectedSkills = String(j.required_skills || "")
      .replace(/CI\s*\/\s*CD/gi, "CI__SLASH__CD")
      .replace(/C#\s*\/\s*\.NET/gi, "CS__SLASH__NET")
      .replace(/AI\s*\/\s*ML/gi, "AI__SLASH__ML");
    const parts = protectedSkills.split(/[,;|•\n]+|\s+\/\s+/);
    for (const p of parts) {
      const restored = p.replace(/CI__SLASH__CD/g, "CI/CD").replace(/CS__SLASH__NET/g, "C#/.NET").replace(/AI__SLASH__ML/g, "AI/ML");
      const cleaned = cleanCoSkillToken(restored);
      if (!cleaned) continue;
      if (cleaned.toLowerCase() === targetLow || cleaned.toLowerCase() === curatedKey) continue;
      grp.coSkills.set(cleaned, (grp.coSkills.get(cleaned) || 0) + 1);
      globalCoSkills.set(cleaned, (globalCoSkills.get(cleaned) || 0) + 1);
    }
  }

  const curated = SKILL_ROLE_SUBTOPICS[curatedKey] || null;
  const roleBreakdowns = [];

  if (curated) {
    const realRoles = [...roleMap.values()].sort((a, b) => b.count - a.count);
    const fallbackCo = [...globalCoSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
    for (const [roleLabel, subtopics] of Object.entries(curated)) {
      const rl = roleLabel.toLowerCase();
      const matchedReal = realRoles.filter((r) => {
        const cr = r.role.toLowerCase();
        if (rl.includes("data") || rl.includes("bi")) return /data|analyst|bi|analytics/.test(cr);
        if (rl.includes("ml") || rl.includes("ai") || rl.includes("genai")) return /ai|ml|genai|data science|machine/.test(cr);
        if (rl.includes("backend") || rl.includes("enterprise")) return /backend|java|python|software|full|web|\.net/.test(cr);
        if (rl.includes("frontend")) return /front|web|react|full/.test(cr);
        if (rl.includes("cloud") || rl.includes("devops")) return /cloud|devops|aws|linux|sre/.test(cr);
        if (rl.includes("financ")) return /financ|business|analyst/.test(cr);
        if (rl.includes("systems")) return /system|c\+\+|embedded|software|sde/.test(cr);
        if (rl.includes("core") || rl.includes("automation")) return /automat|qa|test|script|sde|software|dev/.test(cr);
        return true;
      });
      const estCount = matchedReal.reduce((acc, r) => acc + r.count, 0);
      const roleCo = [...new Set(matchedReal.flatMap((r) => [...r.coSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0])))].slice(0, 8);
      roleBreakdowns.push({
        role: roleLabel,
        job_count: estCount,
        co_skills: roleCo.length ? roleCo : fallbackCo,
        subtopics,
        has_curated_subtopics: true,
      });
    }
    // Also attach real scraped roles with counts (no fabricated subtopics!)
    for (const grp of realRoles.slice(0, 6)) {
      const exists = roleBreakdowns.some((rb) => rb.role.toLowerCase() === grp.role.toLowerCase());
      if (!exists && grp.count > 0) {
        const coTop = [...grp.coSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
        roleBreakdowns.push({
          role: grp.role,
          job_count: grp.count,
          co_skills: coTop,
          subtopics: [],
          has_curated_subtopics: false,
        });
      }
    }
  } else {
    // NO fabricated "X with Y" fallback — only real roles, counts, and clean co-skills!
    for (const grp of [...roleMap.values()].sort((a, b) => b.count - a.count).slice(0, 8)) {
      const coTop = [...grp.coSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
      roleBreakdowns.push({
        role: grp.role,
        job_count: grp.count,
        co_skills: coTop,
        subtopics: [],
        has_curated_subtopics: false,
      });
    }
  }

  return {
    skill: target,
    matching_jobs: matching.length,
    companies: [...companiesByLower.values()],
    top_co_skills: [...globalCoSkills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, count]) => ({ name, count })),
    roles: roleBreakdowns,
  };
}
