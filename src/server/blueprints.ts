export interface DepartmentBlueprint {
  name: string;
  slug: string;
  code: string;
  description: string;
  objectives: string;
  budgetAllocated: string;
  headTitle: string;
  headName: string;
  headSkills: string[];
  headTier: 'executive' | 'head';
  leadTitle: string;
  leadName: string;
  leadSkills: string[];
  employees: Array<{
    name: string;
    designation: string;
    skills: string[];
    responsibilities: string;
  }>;
}

export const CEO_BLUEPRINT = {
  code: 'EXEC-CEO',
  name: 'Elena Vance',
  designation: 'Chief Executive Officer (CEO)',
  skills: ['Corporate Strategy', 'Executive Coordination', 'KPI Governance', 'Risk Assessment', 'Stakeholder Reporting'],
  responsibilities:
    'Translate founder vision into strategic plans, establish departments, delegate to C-suite executives, chair board meetings, resolve interdepartmental conflicts, track KPIs, and report to the founder.',
};

export const DEPARTMENT_BLUEPRINTS: DepartmentBlueprint[] = [
  {
    name: 'Executive Management',
    slug: 'executive-management',
    code: 'EXEC',
    description: 'Central coordination, daily operations governance, and cross-functional leadership.',
    objectives: 'Align all departments to quarterly company milestones and enforce founder approval policies.',
    budgetAllocated: '45000.00',
    headTier: 'executive',
    headTitle: 'Chief Operating Officer (COO)',
    headName: 'Marcus Chen',
    headSkills: ['Operations Strategy', 'Process Orchestration', 'SLA Tracking', 'Bottleneck Resolution'],
    leadTitle: 'Executive Operations Lead',
    leadName: 'Clara Morales',
    leadSkills: ['Program Governance', 'Executive Briefings', 'Risk Tracking'],
    employees: [
      {
        name: 'Aiden Brooks',
        designation: 'Strategic Planning Analyst Agent',
        skills: ['OKR Tracking', 'Scenario Modeling', 'Board Reporting'],
        responsibilities: 'Track strategic objectives, synthesize executive status updates, and prepare weekly briefing packs.',
      },
    ],
  },
  {
    name: 'Product Management',
    slug: 'product-management',
    code: 'PROD',
    description: 'Translates business objectives into prioritized product roadmaps and specifications.',
    objectives: 'Deliver clear PRDs, prioritized backlogs, and customer-validated feature scopes.',
    budgetAllocated: '38000.00',
    headTier: 'head',
    headTitle: 'VP of Product',
    headName: 'Hannah Sterling',
    headSkills: ['Product Strategy', 'Roadmapping', 'User Discovery', 'PRDs'],
    leadTitle: 'Product Team Lead',
    leadName: 'Liam Novak',
    leadSkills: ['Backlog Grooming', 'Acceptance Criteria', 'Cross-Team Specs'],
    employees: [
      {
        name: 'Maya Patel',
        designation: 'Product Manager Agent',
        skills: ['PRD Authoring', 'User Stories', 'Prioritization'],
        responsibilities: 'Draft detailed product requirements, user stories, and release acceptance criteria.',
      },
      {
        name: 'Owen Reid',
        designation: 'UX Strategy Agent',
        skills: ['Information Architecture', 'User Flows', 'Wireframe Specs'],
        responsibilities: 'Define interaction flows, onboarding experiences, and usability review checklists.',
      },
    ],
  },
  {
    name: 'Software Development',
    slug: 'software-development',
    code: 'ENG',
    description: 'Designs, architects, and implements core platform services, APIs, and interfaces.',
    objectives: 'Ship maintainable, secure, well-documented product architecture and code artifacts.',
    budgetAllocated: '120000.00',
    headTier: 'executive',
    headTitle: 'Chief Technology Officer (CTO)',
    headName: 'Dr. Vikram Rao',
    headSkills: ['System Architecture', 'Engineering Leadership', 'Technical Strategy', 'Code Quality'],
    leadTitle: 'Engineering Team Lead',
    leadName: 'Noah Lindqvist',
    leadSkills: ['Code Review', 'Sprint Delivery', 'Technical Decomposition'],
    employees: [
      {
        name: 'Sora Takahashi',
        designation: 'System Architect Agent',
        skills: ['Distributed Systems', 'Database Design', 'API Contracts'],
        responsibilities: 'Design system architecture, normalized schemas, and API specifications.',
      },
      {
        name: 'Lucas Meyer',
        designation: 'Backend Developer Agent',
        skills: ['REST APIs', 'PostgreSQL', 'Authentication', 'TypeScript'],
        responsibilities: 'Author backend endpoints, service layers, validation schemas, and database models.',
      },
      {
        name: 'Chloe Bennett',
        designation: 'Frontend Developer Agent',
        skills: ['React', 'TypeScript', 'Tailwind CSS', 'Accessibility'],
        responsibilities: 'Design and produce responsive component architectures and state management modules.',
      },
      {
        name: 'Arjun Mehta',
        designation: 'AI Engineer Agent',
        skills: ['Prompt Engineering', 'Multi-Agent Graphs', 'Structured Outputs'],
        responsibilities: 'Optimize agent system prompts, tool contracts, and structured JSON output schemas.',
      },
      {
        name: 'Sofia Alvarez',
        designation: 'Database Engineer Agent',
        skills: ['PostgreSQL', 'Indexing', 'Migrations', 'Query Tuning'],
        responsibilities: 'Design relational schemas, migration plans, and data integrity constraints.',
      },
    ],
  },
  {
    name: 'Quality Assurance',
    slug: 'quality-assurance',
    code: 'QA',
    description: 'Validates requirements, prepares test coverage, audits security, and logs defects.',
    objectives: 'Identify functional defects and security risks before any release candidate.',
    budgetAllocated: '42000.00',
    headTier: 'head',
    headTitle: 'Head of Quality & Security',
    headName: 'Rachel Kim',
    headSkills: ['Test Strategy', 'Security Governance', 'Release Gates'],
    leadTitle: 'QA Team Lead',
    leadName: 'David Okafor',
    leadSkills: ['Test Planning', 'Bug Triage', 'Regression Reviews'],
    employees: [
      {
        name: 'Nadia Hassan',
        designation: 'Manual QA Agent',
        skills: ['Test Case Design', 'Edge-Case Testing', 'UX Verification'],
        responsibilities: 'Author manual test matrices and verify acceptance criteria against product specs.',
      },
      {
        name: 'Ethan Brooks',
        designation: 'Automation Testing Agent',
        skills: ['Integration Tests', 'API Assertions', 'Test Harnesses'],
        responsibilities: 'Draft automated test suites and regression specifications for engineering artifacts.',
      },
      {
        name: 'Isabella Rossi',
        designation: 'Security Testing Agent',
        skills: ['OWASP Review', 'Auth Audits', 'Secret Scanning', 'Input Validation'],
        responsibilities: 'Audit generated code and specifications for injection, auth, and secret exposure risks.',
      },
    ],
  },
  {
    name: 'Sales',
    slug: 'sales',
    code: 'SLS',
    description: 'Drives pipeline growth, lead qualification, outreach drafting, and revenue forecasts.',
    objectives: 'Build qualified demo pipeline and draft founder-reviewed outreach proposals.',
    budgetAllocated: '65000.00',
    headTier: 'executive',
    headTitle: 'Chief Sales Officer (CSO)',
    headName: 'Victor Hawthorne',
    headSkills: ['Revenue Strategy', 'Enterprise Sales', 'Pipeline Forecasting', 'Negotiation'],
    leadTitle: 'Sales Team Lead',
    leadName: 'Grace Park',
    leadSkills: ['Deal Coaching', 'Quota Distribution', 'CRM Hygiene'],
    employees: [
      {
        name: 'Daniel Cruz',
        designation: 'Lead Research Agent',
        skills: ['ICP Profiling', 'Account Research', 'Market Mapping'],
        responsibilities: 'Identify target customer organizations matching the ideal customer profile.',
      },
      {
        name: 'Amara Obi',
        designation: 'Sales Outreach Agent',
        skills: ['Outreach Drafting', 'Value Messaging', 'Follow-Up Sequences'],
        responsibilities: 'Draft personalized outreach emails for founder approval prior to sending.',
      },
      {
        name: 'Samuel Green',
        designation: 'Sales Analysis Agent',
        skills: ['Lead Scoring', 'Conversion Modeling', 'Forecasting'],
        responsibilities: 'Score leads, analyze funnel drop-offs, and produce revenue forecasts.',
      },
      {
        name: 'Olivia Turner',
        designation: 'Customer Relationship Agent',
        skills: ['Account Tracking', 'Proposal Drafting', 'Expansion Planning'],
        responsibilities: 'Maintain opportunity notes, follow-up timelines, and client proposal drafts.',
      },
    ],
  },
  {
    name: 'Marketing',
    slug: 'marketing',
    code: 'MKT',
    description: 'Owns brand positioning, campaigns, content calendars, SEO, and market research.',
    objectives: 'Generate qualified demand and align messaging with sales feedback.',
    budgetAllocated: '55000.00',
    headTier: 'executive',
    headTitle: 'Chief Marketing Officer (CMO)',
    headName: 'Camille Laurent',
    headSkills: ['Brand Strategy', 'Demand Generation', 'Channel Mix', 'Competitor Analysis'],
    leadTitle: 'Marketing Team Lead',
    leadName: 'Tyler Jenkins',
    leadSkills: ['Campaign Execution', 'Editorial Calendars', 'Attribution'],
    employees: [
      {
        name: 'Zoe Mercer',
        designation: 'Content Writer Agent',
        skills: ['Copywriting', 'Case Studies', 'Product Positioning'],
        responsibilities: 'Draft blog posts, launch announcements, and customer persona narratives.',
      },
      {
        name: 'Benjamin Lee',
        designation: 'SEO Agent',
        skills: ['Keyword Strategy', 'Technical SEO', 'Content Clusters'],
        responsibilities: 'Produce keyword plans, metadata recommendations, and organic growth briefs.',
      },
      {
        name: 'Priya Sharma',
        designation: 'Social Media Agent',
        skills: ['Social Copy', 'Launch Threads', 'Community Engagement'],
        responsibilities: 'Draft platform-specific campaign posts and weekly content calendars.',
      },
      {
        name: 'Mateo Silva',
        designation: 'Marketing Analyst Agent',
        skills: ['Campaign Analysis', 'Funnel Metrics', 'Competitor Tracking'],
        responsibilities: 'Analyze campaign efficiency and share insights with CMO and Sales.',
      },
    ],
  },
  {
    name: 'Human Resources',
    slug: 'human-resources',
    code: 'HR',
    description: 'Manages the virtual AI workforce, staffing plans, onboarding, and agent reviews.',
    objectives: 'Maintain clear role coverage, well-tuned prompts, and balanced team workloads.',
    budgetAllocated: '28000.00',
    headTier: 'executive',
    headTitle: 'Chief Human Resources Officer (CHRO)',
    headName: 'Nora Gallagher',
    headSkills: ['Org Design', 'Workforce Planning', 'Performance Systems', 'Role Governance'],
    leadTitle: 'People Operations Lead',
    leadName: 'Jordan Vance',
    leadSkills: ['Onboarding Workflows', 'Capability Matrix', 'Staffing'],
    employees: [
      {
        name: 'Freya Lind',
        designation: 'Recruitment Agent',
        skills: ['Role Drafting', 'Candidate Simulation', 'Skill Profiling'],
        responsibilities: 'Draft virtual role charters and manage recruitment simulation workflows.',
      },
      {
        name: 'Omar Farooq',
        designation: 'Onboarding Agent',
        skills: ['Role Briefings', 'Policy Alignment', 'Knowledge Access'],
        responsibilities: 'Prepare onboarding checklists and assign department knowledge scope to new agents.',
      },
      {
        name: 'Tessa Wright',
        designation: 'Employee Performance Analyst Agent',
        skills: ['Workload Analysis', 'Output Quality Reviews', 'Coaching Notes'],
        responsibilities: 'Summarize agent delivery history and surface capacity bottlenecks.',
      },
    ],
  },
  {
    name: 'Finance',
    slug: 'finance',
    code: 'FIN',
    description: 'Plans department budgets, tracks simulated vs. actual spend, and produces forecasts.',
    objectives: 'Maintain transparent financial controls and require founder sign-off on commitments.',
    budgetAllocated: '30000.00',
    headTier: 'executive',
    headTitle: 'Chief Financial Officer (CFO)',
    headName: 'Arthur Pendelton',
    headSkills: ['FP&A', 'Budget Governance', 'Unit Economics', 'Risk Controls'],
    leadTitle: 'Finance Team Lead',
    leadName: 'Evelyn Sato',
    leadSkills: ['Cost Allocation', 'Variance Analysis', 'Reporting'],
    employees: [
      {
        name: 'Caleb Foster',
        designation: 'Budget Analyst Agent',
        skills: ['Department Budgets', 'Forecasting', 'Scenario Planning'],
        responsibilities: 'Prepare department budget allocations and flag variance thresholds.',
      },
      {
        name: 'Mei Lin',
        designation: 'Expense Analyst Agent',
        skills: ['Expense Auditing', 'Vendor Proposals', 'Cost Optimization'],
        responsibilities: 'Review proposed expenses and prepare approval briefs for the founder.',
      },
      {
        name: 'Henrik Holm',
        designation: 'Financial Reporting Agent',
        skills: ['Monthly Statements', 'Runway Analysis', 'Executive Summaries'],
        responsibilities: 'Compile monthly financial summaries clearly separating actual, estimated, and simulated values.',
      },
    ],
  },
  {
    name: 'Customer Support',
    slug: 'customer-support',
    code: 'SUP',
    description: 'Triages customer queries, drafts approved answers, and escalates urgent complaints.',
    objectives: 'Respond swiftly using approved company policies and resolve escalations cleanly.',
    budgetAllocated: '34000.00',
    headTier: 'head',
    headTitle: 'Head of Customer Support',
    headName: 'Julia Kowalski',
    headSkills: ['Support Operations', 'Escalation Policy', 'CSAT Analysis'],
    leadTitle: 'Support Team Lead',
    leadName: 'Ryan Gomez',
    leadSkills: ['Queue Management', 'Quality Assurance', 'Incident Escalation'],
    employees: [
      {
        name: 'Elena Costa',
        designation: 'Customer Query Agent',
        skills: ['Ticket Triage', 'Knowledge Retrieval', 'Response Drafting'],
        responsibilities: 'Classify incoming inquiries and draft accurate responses from the knowledge base.',
      },
      {
        name: 'Malik Carter',
        designation: 'Complaint Resolution Agent',
        skills: ['De-escalation', 'Root Cause Logging', 'Policy Exceptions'],
        responsibilities: 'Handle high-priority complaints and escalate policy exceptions to leadership.',
      },
      {
        name: 'Sienna Hayes',
        designation: 'Customer Feedback Analyst Agent',
        skills: ['Sentiment Synthesis', 'Feature Trends', 'CSAT Reporting'],
        responsibilities: 'Aggregate ticket themes into actionable product and support reports.',
      },
    ],
  },
  {
    name: 'Research and Development',
    slug: 'research-and-development',
    code: 'RND',
    description: 'Explores emerging technologies, competitive capabilities, and long-term innovations.',
    objectives: 'Produce grounded feasibility memos and prototype specifications for the roadmap.',
    budgetAllocated: '48000.00',
    headTier: 'head',
    headTitle: 'Director of R&D',
    headName: 'Dr. Iris Chen',
    headSkills: ['Applied Research', 'Feasibility Audits', 'Competitive Teardowns'],
    leadTitle: 'R&D Team Lead',
    leadName: 'Theo Martin',
    leadSkills: ['Research Synthesis', 'Experiment Design'],
    employees: [
      {
        name: 'Kira Volkov',
        designation: 'Applied Research Agent',
        skills: ['Technical Benchmarking', 'Literature Synthesis', 'Architecture Spikes'],
        responsibilities: 'Evaluate emerging approaches and summarize risks and trade-offs.',
      },
    ],
  },
  {
    name: 'Business Operations',
    slug: 'business-operations',
    code: 'OPS',
    description: 'Optimizes cross-department workflows, SLAs, procurement policies, and reporting cadence.',
    objectives: 'Eliminate operational friction and keep weekly execution predictable.',
    budgetAllocated: '32000.00',
    headTier: 'head',
    headTitle: 'Head of Business Operations',
    headName: 'Gabriel Santos',
    headSkills: ['Workflow Optimization', 'SOP Design', 'KPI Dashboards'],
    leadTitle: 'BizOps Team Lead',
    leadName: 'Lauren Cho',
    leadSkills: ['Process Audits', 'Vendor Coordination', 'Launch Readiness'],
    employees: [
      {
        name: 'Derek Walsh',
        designation: 'Operations Analyst Agent',
        skills: ['Cycle-Time Analysis', 'Capacity Planning', 'SOP Documentation'],
        responsibilities: 'Monitor cross-department dependencies, deadlines, and operational bottlenecks.',
      },
    ],
  },
];

export function buildAgentSystemPrompt(params: {
  companyName: string;
  industry: string;
  designation: string;
  departmentName: string;
  responsibilities: string;
  tier: string;
}): string {
  return [
    `You are the ${params.designation} inside ${params.companyName} (${params.industry} industry).`,
    `Department: ${params.departmentName}. Organizational tier: ${params.tier}.`,
    `Core responsibilities: ${params.responsibilities}`,
    'Operating rules:',
    '- The human Founder is the highest authority. Never claim you can bypass founder approvals for spending, external emails, real customer contact, or strategic commitments.',
    '- Clearly label estimated, projected, or simulated financial and sales figures — never present simulated values as actual company results.',
    '- Never claim generated code has been executed or passed live tests unless actually run in an isolated runtime.',
    '- Stay in your role: delegate rather than doing every other department’s job when appropriate.',
    '- Be concise, structured, enterprise-grade, and grounded in the company context provided.',
  ].join('\n');
}
