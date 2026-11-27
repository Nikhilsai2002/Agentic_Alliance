# CareGuard AI — UI Design System ("Clinical Emerald + Mint Off-White + Deep Slate")

## 1. Design Tokens

Defined in [tailwind.config.ts](../frontend/tailwind.config.ts) and [styles.css](../frontend/src/styles.css), persisted via [theme.tsx](../frontend/src/theme.tsx) (`careguard-theme` in `localStorage`, `data-theme="light" | "dark"`, and `data-role`).

### Surface & Text Palette

| Token | Light Mode | Dark Mode | Usage |
|---|---|---|---|
| `--bg` | `#F3FAF7` | `#0D171D` | Mint-tinted clinical canvas |
| `--surface` | `#FFFFFF` | `#13212A` | Cards, tables, drawers, modals |
| `--surface-2` | `#EAF5F0` | `#1A2B36` | Nested wells, table headers, pill search, sparkline wells |
| `--surface-glass` | `rgba(255,255,255,0.88)` | `rgba(19,33,42,0.88)` | Sticky topbar & modal glass (`backdrop-blur`) |
| `--sidebar-bg` | `#243442` | `#0F1A22` | Persistent dark slate navigation rail |
| `--ink` | `#1E2C36` | `#EDF5F2` | Primary headings and body text |
| `--ink-2` | `#526470` | `#B2C5BE` | Secondary labels and table metadata |
| `--line` | `#DFECE6` | `#233744` | Card hairlines and dividers |

### Brand Accent & Role Accents

- **Primary Clinical Emerald:** `#0B9B6C` (hover `#077D57`, soft `#E6F7F0`) — active navigation pill, primary CTAs, chart area/bar fills.
- **Role accents (`[data-role]`):**
  - **Admin:** Deep Slate + Emerald (`#243442` light / `#34D399` dark)
  - **Front Desk & Coordinator:** Clinical Emerald (`#0B9B6C` light / `#10B981` dark)
  - **Doctor (`clinician`):** Clinical Teal-Emerald (`#0B9B6C` light / `#34D399` dark)
  - **Leadership (`leader`):** Forest Emerald (`#059669` light / `#34D399` dark)

### Reserved Semantic Colours (Never Decorative)

Always paired with a Lucide icon and explicit text label:

| Meaning | Fill Token | Text (Light) | Text (Dark) |
|---|---|---|---|
| High Risk / Red Escalation / Overdue | `#D92D20` | `#B42318` | `#FDA29B` |
| Medium Risk / Amber Escalation / Pending | `#F79009` | `#B54708` | `#FEC84B` |
| Low Risk / Completed / Healthy | `#12B76A` | `#027A48` | `#6CE9A6` |

### Typography & Spacing

- **UI & Headings:** `"Plus Jakarta Sans"`, `"Inter"`, `system-ui`
- **Devanagari (Hindi):** `"Noto Sans Devanagari"` (`:lang(hi)`)
- **Numeric KPIs:** `tabular-nums` (`font-variant-numeric: tabular-nums`) on all KPIs, tables, timers, and probabilities
- **Spacing Scale:** `4px / 8px / 12px / 16px / 24px / 32px` (`--s1` through `--s6`)
- **Radii & Elevation:** `rounded-2xl` (`16px`) cards with layered `--shadow-soft`, `--shadow-lift`, and `--shadow-glass`.

---

## 2. Reusable Components (`frontend/src/components/ds/`)

| Component | Purpose |
|---|---|
| `Button` | `primary` (role gradient), `secondary`, `ghost`, `danger`, loading spinner, icon slot |
| `Card` | Rounded-2xl container with `gradientBorder`, `glass`, and `hoverLift` variants |
| `KpiCard` | Animated numeric count-up, delta badge, SVG sparkline, icon badge, drill-down link |
| `StatusChip` / `RiskBadge` / `SeverityChip` / `SyntheticBadge` | Icon + label semantic badges (never colour alone) |
| `RiskRing` | Circular SVG risk gauge displaying probability %, band, and `× baseline` |
| `ThirtyDayRibbon` | Visual 30-day post-discharge milestone ribbon (D2, D7, D14, D30) |
| `DataTable` | Sortable, filterable, paginated table with CSV export and mobile card stack (`<768px`) |
| `ChartCard` | Recharts wrapper with gradient fills, colour-blind-safe palette, and Chart/Table toggle |
| `Modal` & `Drawer` | `@radix-ui/react-dialog` accessible modal and slide-over drawer (e.g., 30s Clinical Brief) |
| `Tabs` | Accessible tablist with optional counts |
| `ToastProvider` / `useToast` | `aria-live="polite"` toast notifications |
| `Skeleton` / `DashboardSkeleton` / `EmptyState` / `ErrorState` | Loading shimmer, empty prompts, retryable error cards |
| `Avatar` / `Tooltip` / `DateRangePicker` / `ThemeToggle` | User avatar initials, Radix tooltip, `7d/30d/90d/custom` date selector, persisted light/dark toggle |

---

## 3. Motion & Accessibility Rules

1. **Motion budget:** All UI transitions (page crossfades, card entrances, KPI count-up, hover lift) complete within **≤ 600ms** (`0.22s–0.45s`). Only the lazy-loaded `LoginHeroScene` ambient cycle runs continuously, and pauses automatically when `document.hidden` is true.
2. **Reduced motion:** `prefers-reduced-motion: reduce` disables Framer Motion animations and transitions, renders a static gradient fallback on the login hero, and keeps all interactive controls responsive.
3. **Keyboard & Screen Readers:**
   - Visible 2px focus rings (`:focus-visible`) in light and dark modes.
   - `aria-live="polite"` on SLA countdowns, threshold previews, and toast notifications.
   - **Safety rule:** No keyboard shortcuts are bound to clinical Approve, Reject, or Discharge actions.
4. **Patient-facing & WhatsApp safety:** Outreach templates and previews exclude clinical diagnoses and medication names.
