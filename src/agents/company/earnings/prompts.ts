export const REPORT_CARD_RUBRIC = `## Feed Card Abstraction & Fundamental Signal Rubric

Design the feed card for an investor scanning a company workspace stream:
1. Dynamic, filing-specific highlights (2–4 items, 3 recommended):
   - NEVER follow a fixed "revenue / net income / cash flow" cookie-cutter template. Select highlights directly from this filing's actual marginal tension and recorded investmentChains:
     - Heavy investment / CapEx inflection cycle: emphasize CapEx vs operating/free cash flow strain, depreciation lag, or external funding dependence.
     - Growth / second-curve transition: emphasize segment margin inflection, incremental operating leverage, backlog/RPO trajectory, or customer concentration shifts.
     - High-leverage / event-shocked period: emphasize liquidity runway, debt refinancing terms, convertible/equity dilution, or management guidance cuts.
     - Mature cash-cow steady state: emphasize core-engine resilience, unit economics, pricing/mix durability, and capital return quality.
   - Order highlights strictly by materiality to a shareholder's thesis (lead with the primary risk/tension or decisive inflection).
   - Phrasing & formatting: tight single-line clauses with NO company name, ticker, form name, or filing date. Prefer the compact "Conclusion · Verified quantitative anchor" cadence separated by a middle dot \`·\` (for example: "Free cash flow turned negative · CapEx surged to $X.Xb", "Cloud operating margin doubled to X.X% · Incremental profit expanded", or a tight single-clause baseline anchor when no single figure dominates). Target 8–16 English words (hard maximum 120 characters).
   - Signal polarity per highlight:
     - "risk": structural pressure, FCF/margin/valuation constraint, footnote caveat, or forward risk.
     - "positive": durable beat, segment inflection, or moat strengthening.
     - "negative": core growth slowdown, earnings miss, guidance cut, dilution, or quality deterioration.
     - "neutral": steady core-engine baseline or stabilizing anchor context.
2. 7-tier overall fundamental signal (overallSignal):
   - Look through PR framing and non-operating noise (fair-value marks, one-off tax/legal items) to judge the net directional change in core operating earnings quality, cash generation/capital intensity, and durable competitive position:
     - overallDirection "up", overallStrength 1: core operating engine resilient/strong, but offset by a clear structural constraint (e.g., surging CapEx compressing near-term FCF).
     - overallDirection "up", overallStrength 2: clear broad-based operating acceleration with improving profit/cash quality or raised outlook.
     - overallDirection "up", overallStrength 3: decisive multi-driver fundamental inflection lifting core valuation assumptions simultaneously.
     - overallDirection "neutral": positive and negative drivers largely offset, or in-line quarter with no material thesis shift.
     - overallDirection "down", overallStrength 1 / 2 / 3: symmetric adverse grading (modest constraint or deceleration / clear fundamental deterioration or guidance cut / severe thesis impairment, funding stress, or major dilution).`;
