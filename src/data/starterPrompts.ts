import type { StarterPromptItem } from '../types';

export const DEFAULT_STARTER_PROMPTS: StarterPromptItem[] = [
  {
    id: 'starter-spending-authority',
    category: 'governance-core',
    badge: 'POL-2026-01 · Approvals',
    title: 'Operational Spending Limits & Emergency Approvals',
    language: 'English',
    prompt:
      'Under POL-2026-01, what are the spending approval tiers for Field Team Leads and Regional Managers, and what emergency life-safety authorization limit applies?',
  },
  {
    id: 'starter-force-majeure',
    category: 'safety-emergency',
    badge: 'EMG-2026-01 · Safety & Ops',
    title: 'Severe Weather Force Majeure & Field Stand-Down Rules',
    language: 'English',
    prompt:
      'When do Force Majeure exemptions activate during severe weather under EMG-2026-01, how long is the filing grace period, and when must teams halt travel?',
  },
  {
    id: 'starter-privacy-breach',
    category: 'compliance-privacy',
    badge: 'CMP-2026-01 · Data Privacy',
    title: 'Personal Data Consent & 24-Hour Breach Notification',
    language: 'Español',
    prompt:
      'Según CMP-2026-01, ¿en cuántas horas debemos reportar la pérdida de un dispositivo con datos personales y cuánto tiempo se conservan los expedientes bajo CMP-2026-02?',
  },
  {
    id: 'starter-overpayment-intake',
    category: 'service-delivery',
    badge: 'SOP-2026-03 & 04 · Service Delivery',
    title: 'Alternative ID Verification & Overpayment Recovery Cap',
    language: 'English',
    prompt:
      'If a displaced applicant lost their government ID, how does provisional enrollment work under SOP-2026-03, and what is the maximum recovery offset for an administrative overpayment under SOP-2026-04?',
  },
  {
    id: 'starter-case-triage',
    category: 'case-operations',
    badge: 'OPS-2026-01 · Case Ops',
    title: 'High-Risk Case Triage & Warm Specialist Handover',
    language: 'Bahasa Indonesia',
    prompt:
      'Berdasarkan OPS-2026-01, bagaimana aturan rujukan hangat (warm referral) untuk kasus prioritas tinggi Level 3, dan berapa batas waktu konfirmasi dari unit spesialis?',
  },
  {
    id: 'starter-grievance-sla',
    category: 'case-operations',
    badge: 'OPS-2026-04 · Appeals',
    title: 'Grievance Tracking & Independent Appeal Deadlines',
    language: 'Français',
    prompt:
      'Selon OPS-2026-04, dans quel délai devons-nous émettre un numéro de suivi pour une réclamation et rendre une décision écrite sur un recours ?',
  },
];
