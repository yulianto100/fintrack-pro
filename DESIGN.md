---
version: alpha
name: Finuvo
description: Personal finance & investment tracker. Fresh mint green on soft white, glass surfaces, mobile-first PWA.
sources:
  tokens: app/globals.css
  components: components/
  app: app/(dashboard)/
---

# Design System — Finuvo

## Overview

Finuvo is a personal finance app for Indonesian users: net-worth tracking, transactions,
budgeting, goals, loans (piutang), and an investment portfolio (stocks, gold, mutual funds,
SBN, deposits). The product is **mobile-first** — it runs as an installed PWA on phones,
where the layout reserves space for the bottom navigation and iPhone safe areas.

The visual language is **fresh and optimistic**: a soft white background with a green tint,
a single mint-green accent (#22C55E) that carries every interactive affordance, and
frosted-glass surfaces that sit on top of soft radial glows. Money is the hero: numbers are
large, bold, and set in a display face; chrome stays quiet. Dark mode reuses the same token
names with deep-green surfaces.

The tone is calm and trustworthy, never flashy. Animations are short (150–250 ms), springy
at most, and always respect `prefers-reduced-motion`.

## Colors

All colors are consumed as CSS custom properties from `app/globals.css` (`:root`).
Never hardcode a hex outside the token file.

### Brand

| Token | Value | Use |
|---|---|---|
| `--accent` | `#22C55E` | Primary actions, active nav, income, focus rings |
| `--accent-light` | `#4ADE80` | Gradient partner, hover glow |
| `--accent-dark` | `#16A34A` | Text on light accent backgrounds |
| `--accent-dim` | `rgba(34,197,94,0.10)` | Soft accent fills (chips, pills, icon plates) |
| `--accent-glow` | `rgba(34,197,94,0.25)` | Shadows under primary buttons |

### Surfaces

| Token | Value | Use |
|---|---|---|
| `--surface-0` | `#F0FAF4` | Page background (green-tinted white) |
| `--surface-1/2/3` | `rgba(255,255,255,0.72–0.85)` | Glass cards |
| `--surface-elevated` | `#FFFFFF` | Solid raised surfaces |
| `--surface-card` | `#F5FAF7` | Inset card wells |
| `--surface-modal` | `rgba(255,255,255,0.80)` | Drawers & modals |
| `--surface-header` | `rgba(255,255,255,0.82)` | Sticky header (with backdrop blur) |
| `--surface-nav` | `rgba(255,255,255,0.90)` | Floating bottom nav |

### Text

| Token | Value | Use |
|---|---|---|
| `--text-primary` | `#1F2937` | Headings, amounts |
| `--text-secondary` | `#374151` | Body |
| `--text-muted` | `#6B7280` | Captions, helper text, labels |

### Semantic

| Token | Value | Use |
|---|---|---|
| `--red` / `--expenseStrong` | `#EF4444` | Expenses, destructive, overdue |
| `--expenseNormal` | `#DC6B6B` | Muted expense tone |
| `--income` | `#22C55E` | Income (same as accent) |
| `--gold` | `#F59E0B` | Warnings, gold holdings, budget warning |
| `--blue` / `--neutral` | `#3B82F6` | Neutral info, credit cards |
| `--purple` | `#A855F7` | Category accents |
| `--teal` | `#14B8A6` | Category accents, aurora blob |

### Borders

`--border` = `rgba(34,197,94,0.14)` (default) · `--border-hover` = `rgba(34,197,94,0.30)`.
Borders are green-tinted, 1px, never gray.

## Typography

Three families, loaded as CSS variables:

| Token | Family | Role |
|---|---|---|
| `--font-space` | Space Grotesk | Body — the default for everything |
| `--font-syne` | Syne | Display — logo, net-worth amount, section heroes (`font-display`) |
| `--font-jetbrains` | JetBrains Mono | Numeric detail — transaction IDs, code, tabular data |

Type scale (observed):

- Net worth amount: `clamp(1.8rem, 7vw, 2.125rem)`, weight 700, display face, `line-height: 1.12`
- Page title / H1: `text-2xl` (24px), 700, display
- Card title / H2: `text-lg` (18px), 700
- Body: `text-sm` (14px), 400–500
- Caption / meta: `text-xs` (12px), 500–600
- Micro labels: `text-[10px]`–`text-[11px]`, 600

Rules:
- Amounts always use `formatCurrency()` from `lib/utils.ts` (Rp, id-ID locale) — never hand-format.
- Tabular numbers for anything that counts up (net worth) to avoid width jitter.
- Letter-spacing 0 everywhere except masked secrets (`letterSpacing: 2` for `********`).

## Layout

- **Spacing**: 8px grid — `--space-1..8` = 4, 8, 12, 16, 20, 24, 32. Use Tailwind's `gap-*`/`p-*` which map to the same scale.
- **App shell** (`app/(dashboard)/layout.tsx`): fixed header (`--nav-height: 48px` + `env(safe-area-inset-top)`), scrollable `<main>`, floating bottom nav (`--bottom-nav-height: 72px`).
- **Content column**: `max-width: 430px` centered — phone-first; desktop shows the same column with wider gutters.
- **Bottom reserve**: `calc(var(--bottom-nav-height) + env(safe-area-inset-bottom) + 112px)` on pages with floating controls (dashboard, transactions, portfolio, akun, goals, piutang) so the FAB never covers content.
- **Safe areas**: every fixed top/bottom element pads with `env(safe-area-inset-*)`.
- Scroll lives on `<main>`, not `<body>` — `body { overflow: hidden }`.

## Elevation & Depth

Depth is expressed with **glass + glow**, not gray shadows:

- **Glass card** (`.glass-card`): translucent white surface, `backdrop-filter: blur`, 1px green border, soft green shadow `0 2px 16px var(--accent-dim)`.
- **Glass hero** (`.glass-hero`): the net-worth card — stronger blur, `0 8px 32px var(--accent-dim)` + inset top highlight `inset 0 1px 0 rgba(255,255,255,0.9)`.
- **Floating nav**: `0 18px 48px rgba(15,23,42,0.16)` + inset highlight, `blur(26px) saturate(1.45)`.
- **Primary button**: `0 10px 25px var(--accent-glow)`; hover lifts 1px and deepens the glow.
- Background depth comes from soft radial glows (`--accent-dim` / `--accent-glow` ellipses) and, on the login screen, animated aurora blobs.

**Rule**: `backdrop-filter` creates a containing block for `position: fixed` descendants. Any fixed overlay (drawer, modal, backdrop) rendered inside a blurred header **must** be portaled to `document.body` — otherwise it is clamped to the header's box. (This shipped as a real bug once.)

## Shapes

| Token | Value | Use |
|---|---|---|
| `--radius-sm` | 10px | Inputs, small chips |
| `--radius` | 16px | Cards, buttons |
| `--radius-lg` | 24px | Sheets, bottom nav, hero cards |
| `--radius-xl` | 32px | App icon container |
| `rounded-full` | — | Pills, avatars, badges, icon buttons |

Icon plates: 28–36px squares with `--radius-sm`–`rounded-xl` and `--surface-2` fill.

## Components

### Buttons
- **Primary** (`.btn-primary`): `linear-gradient(135deg, var(--accent), var(--accent-light))`, white text, radius 16, glow shadow. Hover: `translateY(-1px)`.
- **Ghost** (`.btn-ghost`): transparent, 1px border; hover fills `--accent-dim` and text turns `--accent`.
- **Icon button**: 36px circle, `--surface-2`, `whileTap={{ scale: 0.92 }}`.

### Cards
- **Stat card**: glass surface, 20px padding, label (`text-xs`, accent or muted) + value (display, bold) + optional delta chip.
- **Delta chip**: pill with `--incomeSoft`/`--expenseSoft` fill, icon plate 28px, two-line text ("Naik dibanding bulan lalu" / amount).
- **Wallet card**: 36px rounded icon (bank logo or emoji), name, masked balance, optional card-brand badge.

### Navigation
- **Bottom nav**: 6 tabs (Home, Transaksi, Aset, Target, Piutang, Akun), floating pill 430px max, active tab gets a spring `layoutId` pill (gradient green 7–13% opacity) + accent icon.
- **Header**: logo left, notification bell + avatar right. Height 48px + safe area.

### Notifications
- **Drawer** ("Aktivitas"): right-side sheet, 384px max, `--surface-modal`, filter chips (Semua / Belum dibaca / Uang / Jatuh tempo), list items with 36px icon plate, unread dot, relative time. Delete button per item; "Semua dibaca" bulk action.

### Inputs
- 10px radius, translucent dark-green fill on auth screens, green-tinted 1px border, icon inset left (2.8rem padding), focus ring `0 0 0 3px var(--accent-dim)`.

### Feedback
- **Toasts**: react-hot-toast, bottom placement on mobile (below the header), red for errors with the server's original message.
- **Pull to refresh**: green indicator inside `<main>`.
- **Skeletons**: shimmer keyframe (`finuvo-shimmer`), `--surface-2` base.

### Motion
- Durations: 150–250 ms; page entrances 0.4–0.5 s with `ease: [0.16, 1, 0.3, 1]`.
- Springs for interactive elements: `{ type: 'spring', damping: 28, stiffness: 320 }` (drawer), `stiffness: 420, damping: 32` (nav pill).
- Value reveals (hide/show balance): blur + slide cross-fade, 220 ms.
- Everything animates `transform`/`opacity` only; never animate `mask-position` or layout properties.
- Wrap ambient animations in `@media (prefers-reduced-motion: reduce)` guards.

## Do's and Don'ts

**Do**
- Read every color from a CSS variable — dark mode swaps the same names.
- Use `formatCurrency()` and WIB date helpers (`todayDateKey`) for all money/date output.
- Portal fixed overlays (drawers, modals, sheets) to `document.body`.
- Keep money mutations behind the financial lock and re-validate balance on **every** mutation path (create, edit, import).
- Test safe areas on a real iPhone before shipping layout changes.
- Animate only `transform` and `opacity` for 60fps on mid-range Android.

**Don't**
- Don't hardcode hex colors, px shadows, or radii outside the token file.
- Don't render `position: fixed` inside an ancestor with `backdrop-filter`/`transform`/`filter` without a portal.
- Don't use `<= 0` guards for user input that can legitimately be zero (e.g. deposit interest rate 0%).
- Don't compute balances from partial transaction windows (always the full ledger, `limit=-1`).
- Don't nest transfers as `else if` — cash in/out must be independent branches.
- Don't add heavy WebGL backgrounds to data screens; keep the aurora CSS-only and confined to auth/hero surfaces.
