-- PersianBearStudio CRM - 0006 email templates
--
-- Seeds ONLY the seven named system templates required by the brief.
-- No demo inquiries, customers, communications or activity rows are ever
-- seeded into production (brief section 6: remove demo data from production).
-- System templates are undeletable (0010 adds `and not is_system` to the
-- delete policy) but can be duplicated, exactly like the UI promises.

do $$
begin
  if not exists (select 1 from pg_type where typname = 'template_category' and typnamespace = 'public'::regnamespace) then
    create type public.template_category as enum (
      'inquiry',
      'proposal',
      'follow_up',
      'outcome',
      'general'
    );
  end if;
end $$;

create table if not exists public.email_templates (
  id text primary key default public.next_ref('TPL', 'template_ref_seq', false, 3),
  name text not null,
  category public.template_category not null,
  subject text not null,
  body text not null,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists email_templates_category_idx
  on public.email_templates (category);

create or replace trigger email_templates_set_updated_at
  before update on public.email_templates
  for each row execute function public.set_updated_at();

-- The five placeholders are the ones lib/template-render.ts resolves:
-- {{customer_name}}, {{customer_email}}, {{project_type}}, {{inquiry_id}},
-- {{company_name}}.
insert into public.email_templates (id, name, category, subject, body, is_system, created_at, updated_at)
values
(
  'TPL-001',
  'Inquiry Received Confirmation',
  'inquiry',
  'We received your inquiry - {{inquiry_id}}',
  'Hello {{customer_name}},

Thank you for reaching out to PersianBearStudio. We have received your inquiry ({{inquiry_id}}) about a {{project_type}} project and will review it within two business days.

If anything in your brief is still evolving, just reply to this email and we will fold it into the review.

Best regards,
The PersianBearStudio team
persianbearstudio.com',
  true,
  '2026-06-01T09:00:00.000Z',
  '2026-06-01T09:00:00.000Z'
),
(
  'TPL-002',
  'Request for More Information',
  'inquiry',
  'A few questions about your {{project_type}} inquiry',
  'Hello {{customer_name}},

Thanks for your interest in working with us on your {{project_type}} project.

Before we can put together an accurate proposal, we need a little more detail:

1. Who is the primary audience you want to reach?
2. What does success look like for you three months after launch?
3. Are there hard deadlines or budget boundaries we should plan around?

You can simply reply to this email with your answers.

Best regards,
The PersianBearStudio team',
  true,
  '2026-06-01T09:05:00.000Z',
  '2026-06-01T09:05:00.000Z'
),
(
  'TPL-003',
  'Project Proposal',
  'proposal',
  'Proposal for {{company_name}} - {{project_type}}',
  'Hello {{customer_name}},

Thank you for your patience. Please find our proposal for your {{project_type}} project below.

Scope
- Discovery and requirements workshop
- Design of the key screens and responsive layouts
- Implementation, content integration and quality assurance
- Launch support and a two-week stabilization period

Timeline and investment depend on the final scope; the attached document breaks both down line by line.

The proposal is valid for 30 days. If you have questions, we are happy to walk you through it on a call.

Best regards,
The PersianBearStudio team',
  true,
  '2026-06-01T09:10:00.000Z',
  '2026-06-01T09:10:00.000Z'
),
(
  'TPL-004',
  'Project Follow-Up',
  'follow_up',
  'Following up on your {{project_type}} proposal',
  'Hello {{customer_name}},

I am following up on the proposal we sent for your {{project_type}} project (inquiry {{inquiry_id}}).

If the timing is not right, that is completely fine; just let us know and we will close the file without any pressure.

If you have questions about scope, timeline or payment schedule, reply here and we will answer within a day.

Best regards,
The PersianBearStudio team',
  true,
  '2026-06-01T09:15:00.000Z',
  '2026-06-01T09:15:00.000Z'
),
(
  'TPL-005',
  'Project Accepted',
  'outcome',
  'Welcome aboard, {{company_name}}!',
  'Hello {{customer_name}},

Wonderful news, thank you. We have marked your {{project_type}} project as accepted and sent the first invoice along with the kickoff questionnaire.

Our next step is a 60-minute kickoff call, which we will schedule within the next two business days. Please invite everyone who should be in the room.

We are looking forward to building this together.

Best regards,
The PersianBearStudio team',
  true,
  '2026-06-01T09:20:00.000Z',
  '2026-06-01T09:20:00.000Z'
),
(
  'TPL-006',
  'Project Rejected',
  'outcome',
  'Regarding your {{project_type}} inquiry ({{inquiry_id}})',
  'Hello {{customer_name}},

Thank you for considering PersianBearStudio for your {{project_type}} project.

Unfortunately we are not the right fit to move forward at this stage, so we are closing inquiry {{inquiry_id}} with no hard feelings.

We are happy to suggest colleagues who may suit you better; just say the word.

We wish you the best with the project.

Kind regards,
The PersianBearStudio team',
  true,
  '2026-06-01T09:25:00.000Z',
  '2026-06-01T09:25:00.000Z'
),
(
  'TPL-007',
  'General Customer Response',
  'general',
  'Update on your inquiry {{inquiry_id}}',
  'Hello {{customer_name}},

Thank you for your message regarding your {{project_type}} inquiry ({{inquiry_id}}).

Here is where things stand: we have reviewed your notes and the next step is on our side. We expect to come back to you with a concrete update shortly.

If anything has changed on your end, this email is the right place to tell you.

Best regards,
The PersianBearStudio team',
  true,
  '2026-06-01T09:30:00.000Z',
  '2026-06-01T09:30:00.000Z'
)
on conflict (id) do nothing;

-- The seven rows above used explicit ids, so start the generator past them
-- (otherwise the first custom template would collide with TPL-001).
do $$
begin
  if (select last_value from public.template_ref_seq) < 7 then
    perform setval('public.template_ref_seq', 7, true);
  end if;
end $$;
