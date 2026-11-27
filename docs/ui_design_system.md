# CareGuard AI — UI Design System ("Calm clinical, vivid accents")

## 1. Design Tokens

Defined in [tailwind.config.ts](../frontend/tailwind.config.ts) and [styles.css](../frontend/src/styles.css), persisted via [theme.tsx](../frontend/src/theme.tsx) (`careguard-theme` in `localStorage`, `data-theme="light" | "dark"`, and `data-role`).

### Surface & Text Palette

| Token | Light Mode | Dark Mode | Usage |
|---|---|---|---|
| `--bg` | `#F7F8FC` | `#0E1424` | Application canvas |
| `--surface` | `#FFFFFF` | `#141C31` | Cards, tables, drawers, modals |
| `--surface-2` | `#EEF2F8` | `#1C2640` | Nested wells, table headers, subtle pills |
| `--surface-glass` | `rgba(255,255,255,0.78)` | `rgba(20,28,49,0.80)` | Login card & sticky topbar (`backdrop-blur`) |
| `--ink` | `#111827` | `#F1F5F9` | Primary headings and body text |
| `--ink-2` | `#4B5563` | `#CBD5E1` | Secondary labels and table metadata |
| `--line` | `#E2E8F0` | `#263352` | Card hairlines and dividers |

### Brand Gradient & Role Accents

- **Brand gradient:** `linear-gradient(135deg, #0FB5AE 0%, #4F46E5 52%, #8B5CF6 100%)` — used for hero KPI gradient borders, login showpiece, brand mark, and primary highlights.
- **Role accents (`[data-role]`):**
  - **Admin:** Indigo (`#4F46E5` light / `#818CF8` dark)
  - **Front Desk & Coordinator:** Teal (`#0D9488` light / `#2DD4BF` dark)
  - **Doctor (`clinician`):** Blue (`#2563EB` light / `#60A5FA` dark)
  - **Leadership (`leader`):** Violet / Magenta (`#8B5CF6` light / `#C084FC` dark)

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
