# Business model

Withdrawing earned pay is free: Adelanto charges nothing, and the worker pays only the network fee, 0.62–0.69 tADA per withdrawal on preprod (about $0.08). Incumbent earned-wage-access apps charge for exactly that: $3.49 per instant transfer at DailyPay and £1.75 at Stream, and 96.6% of what US workers paid for earned-wage access in 2022 was these speed fees ([CFPB Data Spotlight, July 2024](https://www.consumerfinance.gov/data-research/research-reports/data-spotlight-developments-in-the-paycheck-advance-market/)). While an advance is being repaid, each withdrawal that repays the lender also funds the ledger's minimum ada for the repayment output (1.31 ada in the demo withdrawals), and that ada goes to the lender with the repayment. The money is made where a worker asks for money *before* it is earned, and from the employers who run payroll on Adelanto.

## Who pays, and for what

| Revenue line | Who pays | How it works | Status |
|---|---|---|---|
| Advance fee | The worker, only when they take an advance | A flat fee on each advance, set in Settings (2% on preprod). It is added to the lien and repaid automatically from the worker's next withdrawals, before the worker is paid. | **Live in the contracts.** Today the whole fee goes to the lender. |
| Lending book | — (Adelanto as the first lender) | Adelanto funds advances from its own capital and earns the fee. An advance is repaid from pay that is already streaming, usually within one pay period, so the same capital can be lent many times a year. | Operational; the lender flow runs on preprod. |
| Employer plan | The employer | Payroll streaming, the payroll treasury and the dashboard, priced per active worker per month. Earned-wage access comes with the plan: the employer pays nothing extra per withdrawal or advance. | Product plan; the treasury and the streams it funds are live on preprod. |
| Protocol share | Lenders | Once outside lenders join, a share of each advance fee goes to the protocol. This needs one more parameter in Settings and one more output check in `pay_account`. | Roadmap. |

## Why the risk is low enough to price cheaply

A payday lender has to collect. Adelanto does not: repayment comes first out of the worker's next withdrawals, and the chain enforces that order. An advance is capped at a share of pay that is already locked in the stream (50% on preprod), and streams the worker funds themselves do not count. What remains is the employer's ability to take back pay nobody has withdrawn once the stream's recovery time has passed. Lenders price that risk by vetting the employers whose streams they lend against (see [Limits and assumptions](architecture.md#limits-and-assumptions)).

## Unit economics, illustrative

A worker streaming $1,000 a month asks for $300. At a 2% fee the lender is owed $306, and gets it back as the next $306 of pay vests, in about 9 days at that rate. For the worker that is about 80% APR if repaid in one go. That is below the CFPB's own earned-wage-access example (109.5%) and payday loans (near 400%).

For a lender with half its capital lent and the CFPB's 0.3% charge-off rate for employer-linked advances, it is about 34% a year (about 14% at a 1% fee). For comparison, the best stablecoin lending rate on Cardano today is 11.7% (Liqwid, USDM, [DefiLlama](https://defillama.com/yields), Dec 12 2026).

This assumes each month's pay is locked when the stream starts. The fee, the cap and the per-worker price are assumptions to test with the first employers, not results.

## What is new

Credit against pay streams exists on other chains, but there the lender takes the whole stream or its NFT (Huma, 2023; Sablier, 2026), and Superfluid streams can be cancelled at any time. In Adelanto a lien sits on the worker's account instead: each withdrawal pays the lender first and the worker the rest, in the same transaction, and the pay stays locked in the library's vesting contract until its recovery time. We found no live equivalent on Cardano. Incumbents need a payroll integration per employer to get repaid. Here the stream is the payroll and the lien is the deduction.

## Who it is for first

The first users are remote workers and contractors already paid in stablecoins, often across borders and by monthly invoice, who wait weeks for money they have already earned. In Argentina, for example, 93% of remote workers on Deel are paid in dollars, with stablecoins ahead of pesos. Their employers already hold stablecoins, so streaming pay costs them nothing new. On mainnet the stream asset would be USDCx, 64% of Cardano's stablecoin supply. The stream asset is a Settings parameter, so switching it needs no code change.

## Regulation

Withdrawing earned pay is earned-wage access, which the CFPB (advisory opinion, December 2025) and the UK FCA treat as not credit. An advance on pay not yet earned is credit, so the lenders who fund advances hold whatever licence or registration their market requires. Nigeria's FCCPC 2025 rules, for example, cover payroll earned-wage-access platforms. The lien is non-recourse by construction: the lender can be repaid only from the stream.
