# Phase 3 plan: admin web application

Scope: the sixteen screens requested for `apps/admin-web`. Written before implementation.

## 1. What the API did not provide

| Need | Before Phase 3 | Decision |
| --- | --- | --- |
| Dashboard KPIs | No totals; lists are paged | Add `GET /api/v1/dashboard` |
| Sorting | Fixed order | Add allowlisted `sort` and `order` to jobs, customers, leads, assets |
| Dispatch board, calendar, map | Job list has no assignments, customer name or position | Add them to the job list, and `q`, `priority`, `open`, `unassigned` filters |
| Times in the company's time zone | `/me` has no time zone | Add time zone, locale and currency to `/me` |
| Audit filtering | Cursor only | Add `entity`, `action`, `userId` |
| Shifts, leave, attendance, availability | Do not exist | **Not built.** Needs PO-32 and new permissions |
| Live technician position | Not collected (PO-07) | Map shows the positions of scheduled jobs |
| Base map and geocoding | No provider (PO-34) | Optional `VITE_MAP_TILE_URL`; coordinates are typed in |

All additions are read-only, need no migration and no new permission.

## 2. Pages and routes

| Route | Screen | Permission (navigation only) |
| --- | --- | --- |
| `/login`, `/forgot-password`, `/reset-password`, `/accept-invitation`, `/verify-signup` | Authentication | public |
| `/` | Dashboard | signed in |
| `/leads`, `/leads/:id` | Leads, timeline, conversion | `lead.view` |
| `/customers`, `/customers/:id` | Directory; contacts, locations, assets, jobs | `customer.view` |
| `/assets`, `/assets/:id` | Equipment and its job history | `asset.view` |
| `/jobs`, `/jobs/:id` | Jobs; assignment, status, exceptions, execution, extra work, history | `job.view` |
| `/dispatch` | Day board by technician, unassigned queue, assignment | `job.assign` |
| `/calendar` | Week and month | `job.view` |
| `/map` | Jobs and technician day routes | `job.view` |
| `/workflows`, `/workflows/:id`, `/job-types`, `/forms`, `/forms/:id` | Configuration | `template.manage` |
| `/staff`, `/staff/roles` | Staff, roles, role labels | `user.view` |
| `/settings`, `/settings/tax`, `/settings/localization` | Company, tax and currency, localization | `settings.manage` |
| `/audit` | Audit history | `audit.view` |

## 3. Components

| Group | Components |
| --- | --- |
| Shell | Layout, side navigation, language switch, skip link, route guard, error boundary |
| Data | DataTable (sortable headers), Pager, FilterBar, SearchBox, Tabs, Badge, StatCard |
| States | Loading, Empty, ErrorState, toast for success |
| Forms | Field, SelectField, TextArea, Checkbox, ActionForm, Dialog, CustomerPicker |
| Scheduling | DayTimeline, WeekGrid, MonthGrid, MapCanvas, AssignDialog, ScheduleFields |

## 4. APIs used

Session: `auth/login`, `refresh`, `logout`, `password/forgot`, `password/reset`, `invitation/accept`,
`signup`, `signup/verify`, `me`.
Records: `leads` (with assignee, follow-up, activities, convert), `customers` (contacts, locations,
archive), `assets` (archive), `jobs` (events, transitions, reopen, assign, unassign, exceptions,
form response, attachments, extra work).
Configuration: `workflows`, `job-types`, `form-templates`, `industry-templates`, `users`,
`role-labels`, `settings`, `tax-rates`, `audit-log`, `dashboard` (new).

Not given a screen: CSV import, and uploading attachments (the field app's job).

## 5. Layers

```
features/*   screens (no fetch calls)
api/*        client, session, query hooks, invalidation
ui/*  i18n/*  lib/*   shared parts
```

- Server state: TanStack Query. One key per resource; a write invalidates the resources it changes.
- Types and limits: `@core-field/shared-types`, `@core-field/validation`.
- Translations: typed dictionaries; a missing Arabic string fails the type check.

## 6. Order

1. Backend read additions and shared types.
2. Client, session, i18n, design system, shell.
3. Jobs, dispatch, calendar, map.
4. Leads, customers, assets, dashboard.
5. Workflows, forms, staff, settings, audit.
6. Playwright journeys: dispatcher day in English and Arabic, roles, session expiry, sales, administrator.
