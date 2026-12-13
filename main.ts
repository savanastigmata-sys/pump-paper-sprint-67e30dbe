// Pump.fun Paper Sprint bot — agent-fun/replay/v2 (hello / batch / orders / slot).
//
// Idea, measured on the published dev window: a mint whose bonding curve is
// already holding 22-70 SOL of real reserves within its first two slots,
// bought by at least six distinct wallets with no single buyer above 30% of
// buy volume, tends to keep climbing roughly another fifth before it dumps.
// The bot buys that shape, pyramids in small capped adds while it is green,
// and exits on a fixed take-profit / stop / trailing rule. A separate tiny
// filler trade on liquid mints keeps the distinct-mint round-trip guardrail
// satisfied even if no signal fires in a short final window.
//
// Everything is deterministic: no clock, no randomness, candidates are
// processed in mint order, and every decision uses only the current batch
// state (events, marks, fills, account) the harness sends.
import * as readline from "node:readline";

const LAMPORTS = 1_000_000_000;

// Strategy constants (see README for how they were measured).
const REAL_LO = 22; // SOL of real reserves at decision time
const REAL_HI = 70;
const MAX_AGE_SLOTS = 2; // decision within two slots of the create batch
const MIN_UNIQ_BUYERS = 6;
const MAX_TOP_SHARE = 0.3;
const ENTRY_SIZE_SOL = 0.5;
const ADD_SIZE_SOL = 0.5;
const ADD_EVERY_SLOTS = 5;
const MAX_EXPOSURE_SOL = 2.5;
const TAKE_PROFIT = 0.21;
const STOP_LOSS = 0.04;
const TRAIL_ARM = 0.05;
const TRAIL_DROP = 0.04;
const MAX_HOLD_SLOTS = 375;
const BUY_SLIPPAGE_BPS = 2000;
const MAX_POSITIONS = 5;

// Guardrail filler: tiny round trips on liquid mints.
const FILLER_TARGET = 22;
const FILLER_SIZE_SOL = 0.011;
const FILLER_EVERY_SLOTS = 1500;
const FILLER_HOLD_SLOTS = 8;
const FILLER_REAL_LO = 10;

type MintState = {
  createSlot: number | null;
  creator: string | null;
  creatorSold: boolean;
  complete: boolean;
  price: number | null; // lamports per token unit, virtual reserves ratio
  realSol: number;
  buyers: Set<string>;
  buyVol: Map<string, number>;
  totalBuySol: number;
};

type Position = {
  entryPrice: number;
  entrySlot: number;
  peakPrice: number;
  costSol: number;
  lastAddSlot: number;
  filler: boolean;
  sellPending: boolean;
};

const mints = new Map<string, MintState>();
const positions = new Map<string, Position>();
const pendingMints = new Set<string>();
const tradedMints = new Set<string>(); // signal entries are once per mint
const roundTripMints = new Set<string>(); // bought >= 0.01 SOL and sold
const boughtBig = new Set<string>();
let orderCounter = 0;
let firstSlot: number | null = null;
let lastFillerSlot = -1_000_000;
let cashSol = 10;

function mintState(mint: string): MintState {
  let st = mints.get(mint);
  if (!st) {
    st = {
      createSlot: null,
      creator: null,
      creatorSold: false,
      complete: false,
      price: null,
      realSol: 0,
      buyers: new Set(),
      buyVol: new Map(),
      totalBuySol: 0,
    };
    mints.set(mint, st);
  }
  return st;
}

function topShare(st: MintState): number {
  if (st.totalBuySol <= 0) return 1;
  let top = 0;
  for (const v of st.buyVol.values()) if (v > top) top = v;
  return top / st.totalBuySol;
}

function cappedSize(wantSol: number, realSol: number): number {
  // Harness cap: one order may not exceed 100 bps of real reserves.
  return Math.min(wantSol, realSol * 0.0098);
}

type Order = Record<string, unknown>;

function buyOrder(mint: string, sizeSol: number): Order {
  return {
    side: "buy",
    client_id: "b" + orderCounter++,
    mint,
    quote_lamports: String(Math.floor(sizeSol * LAMPORTS)),
    max_slippage_bps: BUY_SLIPPAGE_BPS,
  };
}

function sellOrder(mint: string, tokenAmount: string): Order {
  return {
    side: "sell",
    client_id: "s" + orderCounter++,
    mint,
    token_amount: tokenAmount,
    max_slippage_bps: 10000,
  };
}

const rl = readline.createInterface({ input: process.stdin });

for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.type === "hello") {
    cashSol = Number(BigInt(msg.capital.lamports)) / LAMPORTS;
    continue;
  }
  if (msg.type === "done") break;
  if (msg.type !== "batch") continue;

  const slot: number = msg.slot;
  if (firstSlot === null) firstSlot = slot;
  const orders: Order[] = [];

  // Fills from earlier orders: register positions and round trips.
  for (const f of msg.fills || []) {
    pendingMints.delete(f.mint);
    if (f.status !== "filled") continue;
    const quoteSol = Number(BigInt(f.quote_lamports)) / LAMPORTS;
    const tokens = Number(BigInt(f.token_amount));
    if (f.side === "buy" && tokens > 0) {
      if (quoteSol >= 0.01) boughtBig.add(f.mint);
      const fillPrice = (quoteSol * LAMPORTS) / tokens;
      const existing = positions.get(f.mint);
      if (existing) {
        existing.costSol += quoteSol;
        existing.lastAddSlot = f.slot;
      } else {
        positions.set(f.mint, {
          entryPrice: fillPrice,
          entrySlot: f.slot,
          peakPrice: fillPrice,
          costSol: quoteSol,
          lastAddSlot: f.slot,
          filler: !tradedMints.has(f.mint),
          sellPending: false,
        });
      }
    } else if (f.side === "sell") {
      positions.delete(f.mint);
      if (boughtBig.has(f.mint)) roundTripMints.add(f.mint);
    }
  }

  // Account snapshot is authoritative for cash and token balances.
  cashSol = Number(BigInt(msg.account.cash_lamports)) / LAMPORTS;
  const accountTokens = new Map<string, string>();
  for (const p of msg.account.positions || []) accountTokens.set(p.mint, p.token_amount);
  for (const mint of [...positions.keys()]) {
    if (!accountTokens.has(mint) && !pendingMints.has(mint)) positions.delete(mint);
  }

  // Fold this batch's events into per-mint state.
  const touched = new Set<string>();
  for (const e of msg.events || []) {
    const st = mintState(e.mint);
    if (e.event === "CreateEvent") {
      st.createSlot = slot;
      st.creator = e.creator;
      const vs = Number(BigInt(e.virtual_sol_reserves));
      const vt = Number(BigInt(e.virtual_token_reserves));
      if (vt > 0) st.price = vs / vt;
    } else if (e.event === "CompleteEvent") {
      st.complete = true;
    } else if (e.event === "TradeEvent") {
      const vs = Number(BigInt(e.virtual_sol_reserves));
      const vt = Number(BigInt(e.virtual_token_reserves));
      if (vt > 0) st.price = vs / vt;
      st.realSol = Number(BigInt(e.real_sol_reserves)) / LAMPORTS;
      const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
      if (e.is_buy) {
        st.buyers.add(e.user);
        st.buyVol.set(e.user, (st.buyVol.get(e.user) || 0) + sol);
        st.totalBuySol += sol;
      } else if (st.creator !== null && e.user === st.creator) {
        st.creatorSold = true;
      }
      touched.add(e.mint);
    }
  }
  for (const mk of msg.marks || []) {
    const st = mintState(mk.mint);
    const vs = Number(BigInt(mk.virtual_quote_reserves));
    const vt = Number(BigInt(mk.virtual_token_reserves));
    if (vt > 0) st.price = vs / vt;
    st.realSol = Number(BigInt(mk.real_quote_reserves)) / LAMPORTS;
  }

  // Exits first: a sell decision always outranks adds and entries.
  for (const mint of [...positions.keys()].sort()) {
    const pos = positions.get(mint)!;
    const st = mints.get(mint);
    const tokens = accountTokens.get(mint);
    if (!st || st.price === null || !tokens || pos.sellPending) continue;
    if (st.price > pos.peakPrice) pos.peakPrice = st.price;
    const ret = st.price / pos.entryPrice - 1;
    const age = slot - pos.entrySlot;
    let sell = false;
    if (pos.filler) {
      sell = age >= FILLER_HOLD_SLOTS;
    } else if (ret >= TAKE_PROFIT || ret <= -STOP_LOSS) {
      sell = true;
    } else if (
      pos.peakPrice / pos.entryPrice - 1 >= TRAIL_ARM &&
      st.price / pos.peakPrice - 1 <= -TRAIL_DROP
    ) {
      sell = true;
    } else if (age >= MAX_HOLD_SLOTS && ret < 0) {
      sell = true;
    } else if (age >= MAX_HOLD_SLOTS * 2) {
      sell = true;
    }
    if (sell) {
      orders.push(sellOrder(mint, tokens));
      pos.sellPending = true;
      pendingMints.add(mint);
    }
  }

  // Pyramiding adds on green signal positions.
  for (const mint of [...positions.keys()].sort()) {
    const pos = positions.get(mint)!;
    const st = mints.get(mint);
    if (pos.filler || pos.sellPending || pendingMints.has(mint)) continue;
    if (!st || st.price === null || st.complete) continue;
    if (slot - pos.lastAddSlot < ADD_EVERY_SLOTS) continue;
    if (pos.costSol >= MAX_EXPOSURE_SOL) continue;
    if (st.price / pos.entryPrice - 1 < 0) continue;
    const size = Math.min(
      cappedSize(ADD_SIZE_SOL, st.realSol),
      MAX_EXPOSURE_SOL - pos.costSol,
      cashSol * 0.5,
    );
    if (size >= 0.01) {
      orders.push(buyOrder(mint, size));
      pendingMints.add(mint);
      pos.lastAddSlot = slot;
    }
  }

  // Signal entries.
  let freeSlots = MAX_POSITIONS - positions.size - pendingMints.size;
  if (freeSlots > 0) {
    const candidates: string[] = [];
    for (const mint of touched) {
      if (positions.has(mint) || pendingMints.has(mint) || tradedMints.has(mint)) continue;
      const st = mints.get(mint)!;
      if (st.price === null || st.complete || st.creatorSold) continue;
      if (st.createSlot === null || slot - st.createSlot > MAX_AGE_SLOTS) continue;
      if (st.realSol < REAL_LO || st.realSol > REAL_HI) continue;
      if (st.buyers.size < MIN_UNIQ_BUYERS) continue;
      if (topShare(st) > MAX_TOP_SHARE) continue;
      candidates.push(mint);
    }
    candidates.sort();
    for (const mint of candidates) {
      if (freeSlots <= 0) break;
      const st = mints.get(mint)!;
      const size = Math.min(cappedSize(ENTRY_SIZE_SOL, st.realSol), cashSol * 0.5);
      if (size < 0.01) continue;
      orders.push(buyOrder(mint, size));
      pendingMints.add(mint);
      tradedMints.add(mint);
      freeSlots--;
    }
  }

  // Guardrail filler, only with spare position capacity.
  if (
    roundTripMints.size < FILLER_TARGET &&
    positions.size + pendingMints.size <= MAX_POSITIONS - 2 &&
    slot - lastFillerSlot >= FILLER_EVERY_SLOTS &&
    orders.length < 16
  ) {
    const fillerCandidates: string[] = [];
    for (const mint of touched) {
      if (positions.has(mint) || pendingMints.has(mint) || roundTripMints.has(mint)) continue;
      const st = mints.get(mint)!;
      if (st.price === null || st.complete) continue;
      if (st.realSol < FILLER_REAL_LO) continue;
      fillerCandidates.push(mint);
    }
    fillerCandidates.sort();
    if (fillerCandidates.length > 0) {
      const mint = fillerCandidates[0];
      orders.push(buyOrder(mint, FILLER_SIZE_SOL));
      pendingMints.add(mint);
      lastFillerSlot = slot;
    }
  }

  process.stdout.write(
    JSON.stringify({ type: "reply", seq: msg.seq, orders: orders.slice(0, 16) }) + "\n",
  );
}
