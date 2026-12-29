import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  agents,
  approvals,
  communications,
  companies,
  departments,
  financialRecords,
  hrRecords,
  knowledgeDocs,
  marketingCampaigns,
  meetings,
  projects,
  salesLeads,
  supportTickets,
  tasks,
} from '../db/schema.ts';
import {
  CEO_BLUEPRINT,
  DEPARTMENT_BLUEPRINTS,
  buildAgentSystemPrompt,
} from './blueprints.ts';
import { recordActivity } from './dbHelpers.ts';

export async function provisionOrganization(companyId: number, includeDemoData = true) {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) throw new Error('Company not found');

  // Create CEO first (reports to human Founder)
  const [ceo] = await db
    .insert(agents)
    .values({
      companyId,
      departmentId: null,
      employeeCode: CEO_BLUEPRINT.code,
      name: CEO_BLUEPRINT.name,
      designation: CEO_BLUEPRINT.designation,
      tier: 'ceo',
      managerAgentId: null,
      responsibilities: CEO_BLUEPRINT.responsibilities,
      skills: CEO_BLUEPRINT.skills,
      systemPrompt: buildAgentSystemPrompt({
        companyName: company.name,
        industry: company.industry,
        designation: CEO_BLUEPRINT.designation,
        departmentName: 'Executive Management',
        responsibilities: CEO_BLUEPRINT.responsibilities,
        tier: 'ceo',
      }),
      status: 'active',
      currentTaskSummary: 'Establishing company governance and strategic plan',
      performanceHistory: [
        { period: 'Day 1', note: 'Activated by Founder as central AI coordinator', rating: 'Initialized' },
      ],
    })
    .returning();

  const deptBySlug = new Map<string, typeof departments.$inferSelect>();
  const agentByCode = new Map<string, typeof agents.$inferSelect>();
  agentByCode.set(CEO_BLUEPRINT.code, ceo);

  for (const bp of DEPARTMENT_BLUEPRINTS) {
    const [dept] = await db
      .insert(departments)
      .values({
        companyId,
        name: bp.name,
        slug: bp.slug,
        code: bp.code,
        description: bp.description,
        objectives: bp.objectives,
        budgetAllocated: bp.budgetAllocated,
        isRecommended: false,
        kpiSummary: 'Baseline KPI targets awaiting CEO strategic review',
      })
      .returning();

    deptBySlug.set(bp.slug, dept);

    // Department Head / C-Suite Executive
    const headCode = `${bp.code}-HEAD`;
    const [head] = await db
      .insert(agents)
      .values({
        companyId,
        departmentId: dept.id,
        employeeCode: headCode,
        name: bp.headName,
        designation: bp.headTitle,
        tier: bp.headTier,
        managerAgentId: ceo.id,
        responsibilities: `Lead ${bp.name}. ${bp.objectives}`,
        skills: bp.headSkills,
        systemPrompt: buildAgentSystemPrompt({
          companyName: company.name,
          industry: company.industry,
          designation: bp.headTitle,
          departmentName: bp.name,
          responsibilities: `Lead ${bp.name}. ${bp.objectives}`,
          tier: bp.headTier,
        }),
        status: 'active',
        currentTaskSummary: `Aligning ${bp.name} objectives`,
        performanceHistory: [],
      })
      .returning();
    agentByCode.set(headCode, head);

    // Team Lead
    const leadCode = `${bp.code}-LEAD`;
    const [lead] = await db
      .insert(agents)
      .values({
        companyId,
        departmentId: dept.id,
        employeeCode: leadCode,
        name: bp.leadName,
        designation: bp.leadTitle,
        tier: 'lead',
        managerAgentId: head.id,
        responsibilities: `Coordinate daily work in ${bp.name}, break objectives into tasks, review employee outputs, and escalate blockers to ${bp.headTitle}.`,
        skills: bp.leadSkills,
        systemPrompt: buildAgentSystemPrompt({
          companyName: company.name,
          industry: company.industry,
          designation: bp.leadTitle,
          departmentName: bp.name,
          responsibilities: `Bridge ${bp.headTitle} and team members; decompose goals into tasks, review deliverables, and report progress.`,
          tier: 'lead',
        }),
        status: 'active',
        currentTaskSummary: 'Ready to assign sprint tasks',
        performanceHistory: [],
      })
      .returning();
    agentByCode.set(leadCode, lead);

    // Link head & team lead on department row
    await db
      .update(departments)
      .set({ headAgentId: head.id, teamLeadAgentId: lead.id })
      .where(eq(departments.id, dept.id));

    if (bp.slug === 'executive-management') {
      await db.update(agents).set({ departmentId: dept.id }).where(eq(agents.id, ceo.id));
    }

    // Specialized AI Employees
    for (let i = 0; i < bp.employees.length; i++) {
      const emp = bp.employees[i];
      const empCode = `${bp.code}-${String(i + 1).padStart(2, '0')}`;
      const [empRow] = await db
        .insert(agents)
        .values({
          companyId,
          departmentId: dept.id,
          employeeCode: empCode,
          name: emp.name,
          designation: emp.designation,
          tier: 'employee',
          managerAgentId: lead.id,
          responsibilities: emp.responsibilities,
          skills: emp.skills,
          systemPrompt: buildAgentSystemPrompt({
            companyName: company.name,
            industry: company.industry,
            designation: emp.designation,
            departmentName: bp.name,
            responsibilities: emp.responsibilities,
            tier: 'employee',
          }),
          status: 'active',
          currentTaskSummary: 'Available for task assignment',
          performanceHistory: [],
        })
        .returning();
      agentByCode.set(empCode, empRow);
    }
  }

  // Always seed foundational mission knowledge document from founder input
  await db.insert(knowledgeDocs).values([
    {
      companyId,
      departmentId: deptBySlug.get('executive-management')?.id ?? null,
      docType: 'mission',
      title: `${company.name} — Founding Charter & Vision`,
      content: [
        `Company: ${company.name}`,
        `Industry: ${company.industry}`,
        `Description: ${company.description}`,
        `Initial Product / Service Idea: ${company.initialIdea}`,
        `Business Objectives: ${company.objectives}`,
        `Strategic Goals: ${company.goals}`,
        `Target Customers: ${company.targetCustomers}`,
        `Operational Preference: ${company.operationalPreferences}`,
      ].join('\n'),
      allowedDepartments: ['all'],
      authorName: 'Founder',
    },
    {
      companyId,
      departmentId: deptBySlug.get('executive-management')?.id ?? null,
      docType: 'policy',
      title: 'Governance & Approval Policy',
      content:
        'All financial commitments, external customer outreach emails, production deployments, hiring offers, and strategic pivots require explicit human Founder approval. AI agents prepare drafts, plans, and analyses only.',
      allowedDepartments: ['all'],
      authorName: 'Founder',
    },
  ]);

  if (includeDemoData) {
    const prodDept = deptBySlug.get('product-management');
    const engDept = deptBySlug.get('software-development');
    const qaDept = deptBySlug.get('quality-assurance');
    const salesDept = deptBySlug.get('sales');
    const mktDept = deptBySlug.get('marketing');
    const finDept = deptBySlug.get('finance');
    const hrDept = deptBySlug.get('human-resources');
    const supDept = deptBySlug.get('customer-support');

    const [p1, p2] = await db
      .insert(projects)
      .values([
        {
          companyId,
          departmentId: engDept?.id ?? null,
          ownerAgentId: agentByCode.get('ENG-HEAD')?.id ?? null,
          name: 'MVP Platform Foundation',
          description: `Core product architecture, data model, and API design for: ${company.initialIdea}`,
          status: 'active',
          priority: 'high',
          progress: 35,
          targetDate: '2027-02-15',
        },
        {
          companyId,
          departmentId: mktDept?.id ?? null,
          ownerAgentId: agentByCode.get('MKT-HEAD')?.id ?? null,
          name: 'Go-To-Market Launch Readiness',
          description: 'ICP definition, launch messaging, SEO roadmap, and demo pipeline preparation.',
          status: 'active',
          priority: 'medium',
          progress: 20,
          targetDate: '2027-03-01',
        },
      ])
      .returning();

    await db.insert(tasks).values([
      {
        companyId,
        projectId: p1.id,
        departmentId: prodDept?.id ?? null,
        assigneeAgentId: agentByCode.get('PROD-01')?.id ?? null,
        reviewerAgentId: agentByCode.get('PROD-LEAD')?.id ?? null,
        title: 'Draft MVP Product Requirements Document',
        description: `Create a structured PRD covering target users (${company.targetCustomers}), core workflows, and v1 acceptance criteria.`,
        status: 'in_progress',
        priority: 'high',
        dueDate: '2027-01-12',
      },
      {
        companyId,
        projectId: p1.id,
        departmentId: engDept?.id ?? null,
        assigneeAgentId: agentByCode.get('ENG-01')?.id ?? null,
        reviewerAgentId: agentByCode.get('ENG-LEAD')?.id ?? null,
        title: 'Design System Architecture & Database Schema',
        description: 'Prepare normalized entity diagrams, API endpoint specs, and authentication boundaries.',
        status: 'assigned',
        priority: 'high',
        dueDate: '2027-01-18',
      },
      {
        companyId,
        projectId: p1.id,
        departmentId: qaDept?.id ?? null,
        assigneeAgentId: agentByCode.get('QA-03')?.id ?? null,
        reviewerAgentId: agentByCode.get('QA-LEAD')?.id ?? null,
        title: 'Define Security Review Checklist',
        description: 'Outline input validation, secret handling, and authorization checks for MVP services.',
        status: 'pending',
        priority: 'medium',
        dueDate: '2027-01-22',
      },
      {
        companyId,
        projectId: p2.id,
        departmentId: salesDept?.id ?? null,
        assigneeAgentId: agentByCode.get('SLS-01')?.id ?? null,
        reviewerAgentId: agentByCode.get('SLS-LEAD')?.id ?? null,
        title: 'Build Initial Target Account List (Demo)',
        description: `Research 5–10 representative buyer profiles aligned to ${company.targetCustomers}.`,
        status: 'completed',
        priority: 'medium',
        dueDate: '2027-01-10',
        resultOutput: 'Representative demo leads seeded into Sales CRM for pipeline review (labeled as demo data).',
      },
      {
        companyId,
        projectId: p2.id,
        departmentId: mktDept?.id ?? null,
        assigneeAgentId: agentByCode.get('MKT-02')?.id ?? null,
        reviewerAgentId: agentByCode.get('MKT-LEAD')?.id ?? null,
        title: 'Keyword & Positioning Research Brief',
        description: 'Compile high-intent search terms and core messaging pillars for launch.',
        status: 'under_review',
        priority: 'medium',
        dueDate: '2027-01-20',
      },
    ]);

    // Clearly labeled DEMO sales leads
    await db.insert(salesLeads).values([
      {
        companyId,
        contactName: 'Hannah Gallagher',
        organization: 'Northstar Logistics Group',
        email: 'demo-hannah@example.invalid',
        industry: company.industry,
        stage: 'qualified',
        estimatedValue: '48000.00',
        leadScore: 84,
        ownerAgentName: 'Sales Analysis Agent',
        notes: 'Demo record: strong fit for initial pilot evaluation.',
        nextFollowUp: '2027-01-14',
        isDemo: true,
      },
      {
        companyId,
        contactName: 'Rajiv Menon',
        organization: 'Meridian Cloud Systems',
        email: 'demo-rajiv@example.invalid',
        industry: company.industry,
        stage: 'proposal_sent',
        estimatedValue: '72000.00',
        leadScore: 91,
        ownerAgentName: 'Customer Relationship Agent',
        notes: 'Demo record: reviewing phased onboarding scope.',
        nextFollowUp: '2027-01-11',
        isDemo: true,
      },
      {
        companyId,
        contactName: 'Claire Dubois',
        organization: 'Helios Retail Partners',
        email: 'demo-claire@example.invalid',
        industry: company.industry,
        stage: 'interested',
        estimatedValue: '32000.00',
        leadScore: 76,
        ownerAgentName: 'Sales Outreach Agent',
        notes: 'Demo record: awaiting executive sponsor intro.',
        nextFollowUp: '2027-01-17',
        isDemo: true,
      },
      {
        companyId,
        contactName: 'Tomasz Zielinski',
        organization: 'Baltic FinOps Corp',
        email: 'demo-tomasz@example.invalid',
        industry: company.industry,
        stage: 'new_lead',
        estimatedValue: '24000.00',
        leadScore: 63,
        ownerAgentName: 'Lead Research Agent',
        notes: 'Demo record: initial ICP match identified.',
        nextFollowUp: '2027-01-21',
        isDemo: true,
      },
      {
        companyId,
        contactName: 'Lina Morales',
        organization: 'Cinder Health Technologies',
        email: 'demo-lina@example.invalid',
        industry: company.industry,
        stage: 'negotiation',
        estimatedValue: '95000.00',
        leadScore: 89,
        ownerAgentName: 'Chief Sales Officer (CSO)',
        notes: 'Demo record: annual contract terms under simulated review.',
        nextFollowUp: '2027-01-09',
        isDemo: true,
      },
    ]);

    // Clearly labeled SIMULATED financial records
    await db.insert(financialRecords).values([
      {
        companyId,
        departmentId: engDept?.id ?? null,
        recordType: 'budget',
        category: 'Engineering & Infrastructure',
        title: 'Q1 Software Development Allocation',
        amount: '120000.00',
        dataStatus: 'simulated',
        period: '2027-Q1',
        approvalStatus: 'pending',
        notes: 'Simulated baseline budget awaiting Founder review.',
      },
      {
        companyId,
        departmentId: mktDept?.id ?? null,
        recordType: 'budget',
        category: 'Demand Generation',
        title: 'Q1 Marketing Campaign Allocation',
        amount: '55000.00',
        dataStatus: 'simulated',
        period: '2027-Q1',
        approvalStatus: 'pending',
        notes: 'Simulated allocation covering content, SEO, and launch assets.',
      },
      {
        companyId,
        departmentId: salesDept?.id ?? null,
        recordType: 'forecast',
        category: 'Pipeline Revenue',
        title: 'Q1 Weighted Sales Forecast',
        amount: '112000.00',
        dataStatus: 'estimated',
        period: '2027-Q1',
        approvalStatus: 'approved',
        notes: 'Estimated from demo CRM pipeline weighted by lead score.',
      },
      {
        companyId,
        departmentId: finDept?.id ?? null,
        recordType: 'expense',
        category: 'Cloud & Tooling',
        title: 'Projected AI Compute & Database Hosting',
        amount: '8400.00',
        dataStatus: 'estimated',
        period: '2027-01',
        approvalStatus: 'pending',
        notes: 'Estimated monthly operational reserve.',
      },
    ]);

    // Demo marketing campaigns
    await db.insert(marketingCampaigns).values([
      {
        companyId,
        name: 'Founder Vision Launch Narrative',
        channel: 'LinkedIn & Product Blog',
        targetAudience: company.targetCustomers,
        objective: 'Build early waitlist demand and establish category authority.',
        status: 'active',
        budgetEstimate: '12000.00',
        seoKeywords: ['autonomous enterprise', company.industry.toLowerCase(), 'workflow automation'],
        performanceNotes: 'Simulated campaign plan drafted by CMO.',
        isSimulated: true,
      },
    ]);

    // Demo support ticket
    await db.insert(supportTickets).values([
      {
        companyId,
        customerName: 'Samir Patel (Demo)',
        customerEmail: 'demo-customer@example.invalid',
        subject: 'Question on onboarding timeline and approval controls',
        description: 'We would like to understand how human approval gates work before any automated customer outreach is sent.',
        category: 'onboarding',
        priority: 'medium',
        status: 'open',
        assignedAgentName: 'Customer Query Agent',
      },
    ]);

    // Demo HR staffing record
    await db.insert(hrRecords).values([
      {
        companyId,
        departmentId: hrDept?.id ?? null,
        recordType: 'staffing_plan',
        title: 'Q1 Virtual Workforce Coverage Plan',
        candidateOrAgentName: 'All 11 Core Departments',
        targetRole: 'Multi-Agent Org Baseline',
        stage: 'active',
        summary: 'All core departments staffed with Department Head, Team Lead, and specialist AI employee roles.',
      },
    ]);

    // Pending Founder Approvals
    await db.insert(approvals).values([
      {
        companyId,
        requestedByAgentId: agentByCode.get('FIN-HEAD')?.id ?? null,
        requestedByName: 'Arthur Pendelton (CFO)',
        category: 'budget',
        title: 'Approve Q1 Simulated Operating Budget Envelope',
        description: 'Baseline departmental allocation plan covering Engineering ($120k), Sales ($65k), Marketing ($55k), and Operations. Simulated figures only — no actual spend is committed.',
        estimatedAmount: '240000.00',
        status: 'pending',
      },
      {
        companyId,
        requestedByAgentId: agentByCode.get('SLS-HEAD')?.id ?? null,
        requestedByName: 'Victor Hawthorne (CSO)',
        category: 'sales_outreach',
        title: 'Review Outreach Playbook for Enterprise Pilots',
        description: 'Requesting founder authorization on messaging tone before sales agents draft external pilot outreach.',
        estimatedAmount: '0.00',
        status: 'pending',
      },
    ]);

    // Initial Board Meeting (scheduled, ready to run with real Gemini agents)
    await db.insert(meetings).values({
      companyId,
      departmentId: deptBySlug.get('executive-management')?.id ?? null,
      title: 'Inaugural Executive Board Kickoff',
      meetingType: 'board',
      topic: `Align leadership on ${company.name}'s 90-day roadmap for: ${company.initialIdea}`,
      agenda: [
        'Review founder vision and primary success metrics',
        'Assign Q1 priorities across Engineering, Product, Sales, and Marketing',
        'Identify top operational and financial risks requiring founder approval',
      ],
      participantAgentIds: [
        ceo.id,
        agentByCode.get('EXEC-HEAD')?.id,
        agentByCode.get('ENG-HEAD')?.id,
        agentByCode.get('FIN-HEAD')?.id,
        agentByCode.get('MKT-HEAD')?.id,
        agentByCode.get('SLS-HEAD')?.id,
      ].filter((v): v is number => typeof v === 'number'),
      status: 'scheduled',
    });

    // Initial internal communication records
    await db.insert(communications).values([
      {
        companyId,
        senderAgentId: ceo.id,
        senderName: 'Elena Vance (CEO)',
        receiverAgentId: agentByCode.get('ENG-HEAD')?.id ?? null,
        receiverDepartmentId: engDept?.id ?? null,
        receiverLabel: 'Software Development (CTO)',
        messageType: 'task_assignment',
        relatedProjectId: p1.id,
        priority: 'high',
        content: 'Please initiate the MVP architecture specification and database design review with your Engineering Team Lead.',
        responseStatus: 'sent',
        hopCount: 0,
      },
      {
        companyId,
        senderAgentId: agentByCode.get('FIN-HEAD')?.id ?? null,
        senderName: 'Arthur Pendelton (CFO)',
        receiverAgentId: null,
        receiverDepartmentId: null,
        receiverLabel: 'Founder',
        messageType: 'approval_request',
        priority: 'high',
        content: 'Submitted the simulated Q1 operating budget envelope for founder review prior to locking department allocations.',
        responseStatus: 'sent',
        hopCount: 0,
      },
    ]);

    await db
      .update(companies)
      .set({
        isDemoSeeded: true,
        ceoActivatedAt: new Date(),
        ceoAnnouncements: [
          {
            id: 'init-1',
            title: 'Organization Provisioned',
            message: `All 11 departments and executive roles are online for ${company.name}. Activate the CEO Strategic Plan to generate custom goals and recommended departments.`,
            date: new Date().toISOString().slice(0, 10),
          },
        ],
      })
      .where(eq(companies.id, companyId));
  } else {
    await db
      .update(companies)
      .set({
        ceoActivatedAt: new Date(),
        ceoAnnouncements: [
          {
            id: 'init-1',
            title: 'Clean Workspace Initialized',
            message: `11 departments and core executive agents created for ${company.name}. Run CEO Strategic Planning to populate your tailored roadmap.`,
            date: new Date().toISOString().slice(0, 10),
          },
        ],
      })
      .where(eq(companies.id, companyId));
  }

  await recordActivity({
    companyId,
    actorType: 'system',
    actorName: 'AutoCompany Orchestrator',
    action: 'organization_provisioned',
    entityType: 'company',
    entityId: companyId,
    details: `Provisioned CEO, 11 departments, executive leads, and specialized AI employees for ${company.name}${includeDemoData ? ' (with labeled demo data)' : ''}.`,
  });

  return { ceoId: ceo.id };
}
