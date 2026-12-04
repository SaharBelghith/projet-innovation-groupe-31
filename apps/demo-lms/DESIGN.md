---
version: alpha
name: Mobiletic Academy (demo LMS)
description: Calm, trustworthy learning workspace. Neutral surfaces, one blue accent, hairlines over shadows, reading-first course pages.
colors:
  ink: "#121826"
  body: "#3b4252"
  muted: "#667085"
  hairline: "#e6e8ec"
  hairline-strong: "#d0d5dd"
  canvas: "#ffffff"
  ground: "#f6f7f9"
  surface-soft: "#f2f4f7"
  accent: "#2453d4"
  accent-hover: "#1d44b0"
  accent-soft: "#eef3ff"
  accent-ink: "#1a3d9e"
  success: "#15803d"
  success-soft: "#ecfdf3"
  warning: "#b54708"
  warning-soft: "#fffaeb"
  danger: "#b42318"
  streak: "#c2410c"
typography:
  family: "Geist, ui-sans-serif, system-ui, sans-serif"
  mono: "Geist Mono, ui-monospace, monospace"
  display: { size: 36, weight: 500, line: 1.1, tracking: "-0.025em" }
  h1: { size: 28, weight: 500, line: 1.2, tracking: "-0.02em" }
  h2: { size: 20, weight: 500, line: 1.3, tracking: "-0.01em" }
  h3: { size: 16, weight: 500, line: 1.4 }
  body: { size: 16, weight: 400, line: 1.6 }
  small: { size: 14, weight: 400, line: 1.5 }
  label: { size: 13, weight: 500, line: 1.4 }
  stat: { size: 30, weight: 500, line: 1.1, tracking: "-0.02em" }
rounded: { sm: 6, md: 8, lg: 12, full: 9999 }
spacing: [4, 8, 12, 16, 24, 32, 48, 64, 96]
components:
  button-primary: { bg: "{colors.ink}", fg: "#ffffff", height: 40, radius: "{rounded.md}", weight: 500 }
  button-secondary: { bg: "{colors.canvas}", fg: "{colors.ink}", border: "{colors.hairline-strong}", height: 40, radius: "{rounded.md}" }
  card: { bg: "{colors.canvas}", border: "{colors.hairline}", radius: "{rounded.lg}", padding: 24 }
  nav-item-active: { bg: "{colors.surface-soft}", fg: "{colors.ink}" }
  badge: { radius: "{rounded.full}", size: 13, weight: 500 }
---

# Mobiletic Academy — DESIGN.md

Applies [taste-skill](https://github.com/Leonxlnx/taste-skill) rules to an LMS app shell, with a structure modelled on the
Cal.com / Mintlify entries of [awesome-design-md](https://github.com/VoltAgent/awesome-design-md). Their brand assets
and code are not copied; only the principles are used.

## 1. Visual theme & atmosphere
A quiet workspace for studying. About 95% of the screen is neutral: white cards on a light grey ground, separated by
1px hairlines. Colour is reserved for meaning: the accent marks actions and progress, green marks mastery, and orange
is used only for streaks. The AI tutor opens in a dark navy call window; the LMS's blue accent matches that window's
blue, so the two read as one product.

## 2. Colour roles
- `ink` (#121826) is used for text, primary buttons and icons. Never pure black.
- `accent` (#2453d4, hue ≈ 255°) appears only on links, focus rings, progress bars, the active state and the "Talk to AI tutor" call to action. It should cover less than 3% of any screen.
- `success` is for mastered work, `warning` for "in progress", and `streak` only for the flame stat.
- Do not use violet, lavender, gradient fills, gradient buttons, or coloured backgrounds behind words.

## 3. Typography
- Geist for UI and reading, Geist Mono for code. Two files: 400 and 500 weights, plus Mono 400.
- Headings get their emphasis from size and tight tracking, never from bold. Nothing goes above weight 500.
- Body copy and course reading are 16px with line height 1.6, at most 68 characters per line.
- Meta text and labels are 13–14px in `muted`, sentence case, with no tracked capitals.

## 4. Components
- **Buttons:** 40px tall (44px on touch), 8px radius. Each view has exactly one filled (ink) button for its main action. Everything else is a white button with a hairline border, or a text link.
- **Cards:** white, with a 1px hairline, 12px radius and 24px padding. Never put a box inside a box inside a box. A linked card lifts 2px on hover and its border darkens one step.
- **Navigation:** a fixed sidebar on a white ground with a hairline edge. Icons are 18px line icons; there are no emoji in the chrome. The active item uses `surface-soft` with `ink` text.
- **Badges:** pills, 13px at weight 500, on a soft tint of their meaning.
- **Progress:** 6px bars filled with `accent`, or `success` when complete.

## 5. Layout
- The left sidebar is 248px wide. Content is capped at 1120px, with 32px gutters on desktop and 16px on phones.
- Course page: modules sit on the left, reading in the centre, and live events on the right. Below 1280px the layout stacks.
- Spacing uses a 4px base: 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64.

## 6. Depth & elevation
Hairlines carry depth; shadows are close to absent. Use `0 1px 2px rgba(18,24,38,0.04)` on cards. Only the modal
gets `0 24px 48px -12px rgba(18,24,38,0.25)`.

## 7. Motion
- Hover: 150ms ease-out in, 120ms out. Press: 90ms, which sinks the element 1px and scales it to .985.
- Elements never fade or stagger in as the user scrolls. There are no parallax, bounce or overshoot effects.
- With `prefers-reduced-motion`, nothing moves; only colours change.

## 8. Do's and don'ts
- **Do:** state the action on the button with a verb and an object ("Open course", "Talk to AI tutor").
- **Do:** make touch targets at least 44px, and leave no horizontal scroll at 320–390px.
- **Don't:** use emoji as icons, uppercase micro-labels, purple, gradients, glass or blur in the LMS chrome, or more than one filled button per view.

## 9. Agent prompt guide
"Restyle with DESIGN.md: neutral white/grey surfaces, 1px #e6e8ec hairlines, Geist at weights 400 and 500 with tight
heading tracking, one ink primary button per view, blue #2453d4 only for links, progress and focus, 12px cards, line
icons, and no gradients or violet."
