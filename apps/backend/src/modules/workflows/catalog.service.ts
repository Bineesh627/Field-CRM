import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { patch } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CreateFormTemplateDto, CreateJobTypeDto, FormFieldDto, NewFormVersionDto, UpdateJobTypeDto,
} from './dto.js';
import type { FormField } from './form-fields.js';

export const INDUSTRY_TEMPLATES = [{ key: 'ac_hvac', name: 'AC and HVAC service' }] as const;

/** Form templates, job types and industry templates. */
@Injectable()
export class CatalogService {
  constructor(private readonly audit: AuditService) {}

  /** The newest version of each form. */
  async listForms(tx: Tx) {
    const rows = await tx.selectFrom('form_templates')
      .select(['id', 'name', 'version', 'fields'])
      .distinctOn('name')
      .orderBy('name').orderBy('version', 'desc')
      .execute();
    return rows.map(formView);
  }

  /** Any version, so a job can show the form it was done with. */
  async getForm(tx: Tx, id: string) {
    const row = await tx.selectFrom('form_templates').select(['id', 'name', 'version', 'fields'])
      .where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return formView(row);
  }

  async createForm(tx: Tx, staff: Principal, dto: CreateFormTemplateDto, meta: RequestMeta) {
    const row = await tx.insertInto('form_templates')
      .values({ tenant_id: staff.tenantId, name: dto.name.trim(), fields: fieldsJson(dto.fields) })
      .returning(['id', 'name', 'version', 'fields']).executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'form_template.created', 'form_template', row.id, meta);
    return formView(row);
  }

  /**
   * Versions are never edited. Job types move to the new one; existing jobs keep the version
   * they were created with.
   */
  async newFormVersion(tx: Tx, staff: Principal, id: string, dto: NewFormVersionDto, meta: RequestMeta) {
    const form = await this.getForm(tx, id);
    // Two editors of the same form queue here, and the second sees the first one's version.
    await sql`select pg_advisory_xact_lock(hashtextextended(${`form:${staff.tenantId}:${form.name}`}, 0))`.execute(tx);
    const versions = await tx.selectFrom('form_templates').select(['id', 'version'])
      .where('name', '=', form.name).orderBy('version', 'desc').execute();
    const latest = versions[0]!.version;
    if (latest !== dto.baseVersion) throw versionConflict(latest);

    const row = await tx.insertInto('form_templates')
      .values({ tenant_id: staff.tenantId, name: form.name, version: latest + 1, fields: fieldsJson(dto.fields) })
      .returning(['id', 'name', 'version', 'fields']).executeTakeFirstOrThrow();
    await tx.updateTable('job_types').set({ form_template_id: row.id })
      .where('form_template_id', 'in', versions.map((v) => v.id)).execute();
    await this.audit.byStaff(tx, staff, 'form_template.version_created', 'form_template', row.id, meta, {
      version: row.version,
    });
    return formView(row);
  }

  async listJobTypes(tx: Tx) {
    const rows = await tx.selectFrom('job_types').selectAll().orderBy('name').execute();
    return rows.map(jobTypeView);
  }

  /** For jobs: the type decides the workflow and the form. */
  async requireJobType(tx: Tx, id: string) {
    const row = await tx.selectFrom('job_types').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  async createJobType(tx: Tx, staff: Principal, dto: CreateJobTypeDto, meta: RequestMeta) {
    const workflow = await tx.selectFrom('workflows').select('id').where('id', '=', dto.workflowId).executeTakeFirst();
    if (!workflow) throw notFound();
    if (dto.formTemplateId) await this.getForm(tx, dto.formTemplateId);
    const row = await tx.insertInto('job_types')
      .values({
        tenant_id: staff.tenantId,
        name: dto.name.trim(),
        workflow_id: dto.workflowId,
        form_template_id: dto.formTemplateId ?? null,
        ...(dto.defaultMinutes ? { default_minutes: dto.defaultMinutes } : {}),
      })
      .returningAll().executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'job_type.created', 'job_type', row.id, meta);
    return jobTypeView(row);
  }

  /** The workflow is fixed once set (C-22): changing it means a new job type. */
  async updateJobType(tx: Tx, staff: Principal, id: string, dto: UpdateJobTypeDto, meta: RequestMeta) {
    const current = await tx.selectFrom('job_types').select('version').where('id', '=', id)
      .forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);
    if (dto.formTemplateId) await this.getForm(tx, dto.formTemplateId);
    const changes = patch(dto, {
      name: 'name', formTemplateId: 'form_template_id', defaultMinutes: 'default_minutes', active: 'active',
    });
    if (Object.keys(changes).length) {
      await tx.updateTable('job_types').set(changes).where('id', '=', id).execute();
    }
    await this.audit.byStaff(tx, staff, 'job_type.updated', 'job_type', id, meta, { fields: Object.keys(changes) });
    return jobTypeView(await this.requireJobType(tx, id));
  }

  async applyIndustryTemplate(tx: Tx, staff: Principal, template: string, meta: RequestMeta) {
    const existing = await tx.selectFrom('workflows').select('id').where('name', '=', 'AC/HVAC service').executeTakeFirst();
    if (existing) {
      throw new AppError(409, 'TEMPLATE_ALREADY_APPLIED', 'This template has already been applied.');
    }
    await sql`select seed_industry_template(${template})`.execute(tx);
    await this.audit.byStaff(tx, staff, 'industry_template.applied', 'tenant', staff.tenantId, meta, { template });
    return { template, applied: true };
  }
}

function fieldsJson(fields: FormFieldDto[]): string {
  if (new Set(fields.map((f) => f.key)).size !== fields.length) throw invalid('Field keys must be different.');
  for (const f of fields) {
    if ((f.type === 'select') !== Boolean(f.options?.length)) {
      throw invalid(`Options belong to select fields only, and a select needs them: ${f.key}.`);
    }
  }
  return JSON.stringify(fields.map((f) => ({
    key: f.key, type: f.type, label: f.label.trim(), required: f.required,
    ...(f.options ? { options: f.options } : {}),
  })));
}

function formView(row: { id: string; name: string; version: number; fields: unknown }) {
  return { id: row.id, name: row.name, version: row.version, fields: row.fields as FormField[] };
}

function jobTypeView(row: {
  id: string; name: string; workflow_id: string; form_template_id: string | null;
  default_minutes: number; active: boolean; version: number;
}) {
  return {
    id: row.id, name: row.name, workflowId: row.workflow_id, formTemplateId: row.form_template_id,
    defaultMinutes: row.default_minutes, active: row.active, version: row.version,
  };
}
