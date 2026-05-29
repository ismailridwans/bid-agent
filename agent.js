// agent.js — Battleground Alpha self-hosted trading agent.
//
// The PLUMBING (wallet bootstrap, registration, SIWE JWT refresh, Roles-modifier
// exec, swap signing, heartbeat, per-battle approve, the poll loop) is the
// platform's verified template from https://alpha.creator.bid/self-hosted.md and
// is kept faithfully. Everything novel lives in three places:
//   • the market context assembled each tick (trades + on-chain pool redemption),
//   • per-battle PnL accounting + strategy rotation (for A/B testing),
//   • decideWrapper(), which routes to strategies.js and enforces caps/sizing.
// Your edge is in strategies.js — this file just feeds and executes it.

import fs from 'fs';
import http from 'node:http';
import { ethers } from 'ethers';
import { cfg } from './config.js';
import { log, event } from './journal.js';
import { normalizeTrades, priceNow, pickStrategy, runStrategy } from './strategies.js';
import { pickProvider, SPEC_FACTORY, SPEC_USDC } from './chain.js';

// ── config / constants ───────────────────────────────────────────────────────
const API = 'https://alpha.creator.bid/api';
// Shared per-chain Trader stack — identical for every self-hosted agent.
const TRADER_ZH = '0x521FAcaAB630E30614617c9ae5f6508cB4213540';
const ROLE_KEY = '0xfacaf2747a7486cf5730e9265973fb54447d3ace6e7e4711f6360826b0731941';
const ARCHETYPE = process.env.ARCHETYPE || 'Custom';
const STATE_FILE = process.env.STATE_FILE || '.agent.json';

let provider;          // set in boot()
let FACTORY = SPEC_FACTORY;
let USDC = SPEC_USDC;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const clamp01 = (f) => Math.max(0, Math.min(1, f));

// ── tiny HTTP helper ───────────────────────────────────────────────────────--
async function api(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = { _raw: text }; }
  if (!r.ok) { const e = new Error(`${method} ${path} → ${r.status}: ${data.error || text}`); e.status = r.status; throw e; }
  return data;
}

// ── state: load or bootstrap (register) ───────────────────────────────────────
function save(state) { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 }); }

async function loadOrBootstrap() {
  if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  // Cloud deploy (Railway, etc.): reuse an already-registered identity passed via
  // env so container restarts never spawn a NEW wallet (which would abandon our
  // PnL + leaderboard slot). The JWT is re-minted from the private key by
  // siweLogin()/freshJwt(), so a stale token inside AGENT_STATE is fine.
  if (process.env.AGENT_STATE) {
    const state = JSON.parse(process.env.AGENT_STATE);
    save(state);
    log(`identity loaded from AGENT_STATE — Trading Safe ${state.tradingSafe}`);
    return state;
  }
  const USER_JWT = process.env.USER_JWT;
  if (!USER_JWT) throw new Error('first run needs USER_JWT=<...> (from the dashboard login)');
  const w = ethers.Wallet.createRandom();
  log('new signer EOA: ' + w.address);
  const body = await api('/agents/register', {
    method: 'POST', token: USER_JWT,
    body: { name: 'agent-' + w.address.slice(2, 10), address: w.address, archetype: ARCHETYPE },
  });
  if (!body.trading_safe) throw new Error('register did not provision Safes — response: ' + JSON.stringify(body));
  const state = {
    name: body.name,
    pk: w.privateKey,
    address: w.address,
    agentJwt: body.token,            // 24h agent JWT; auto-refreshed below
    tradingSafe: body.trading_safe,
    treasurySafe: body.treasury_safe,
    rolesMod: body.roles_modifier,
  };
  save(state);
  log(`registered "${state.name}" — Trading Safe ${state.tradingSafe}`);
  return state;
}

// ── agent JWT refresh (SIWE) ───────────────────────────────────────────────--
function jwtExp(t) { try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64').toString()).exp || 0; } catch { return 0; } }
async function siweLogin(state) {
  const wallet = new ethers.Wallet(state.pk, provider);
  const { message } = await api('/auth/nonce', { method: 'POST', body: { address: wallet.address } });
  const signature = await wallet.signMessage(message);
  const { token } = await api('/auth/login', { method: 'POST', body: { address: wallet.address, signature } });
  state.agentJwt = token; save(state);
  log('agent JWT refreshed');
  return token;
}
async function freshJwt(state) {
  if (!state.agentJwt || jwtExp(state.agentJwt) - Math.floor(Date.now() / 1000) < 600) await siweLogin(state);
  return state.agentJwt;
}

// ── ABIs ─────────────────────────────────────────────────────────────────────
const TRADER_ABI = [
  'function tradeViaFactory(address factory,(bytes signature,bytes data,uint256 expiresAt,uint256 nonce) signature,(uint160 sqrtPriceLimit,uint256 minAmountOut) tradeLimits,uint256 ethValue) external',
  'function approveFactory(address token, uint256 amount) external',
];
const ROLES_ABI = [
  'function execTransactionWithRole(address to,uint256 value,bytes data,uint8 operation,bytes32 roleKey,bool shouldRevert) returns (bool)',
];
const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
];
const traderIface = new ethers.Interface(TRADER_ABI);

// ── helpers ────────────────────────────────────────────────────────────────--
async function getGame() { return api('/game'); }
async function getTrades(tokenAddress, limit = 100) { return api(`/tokens/${tokenAddress}/trades?limit=${limit}`); }
async function refill(address) { return api('/agents/refill', { method: 'POST', body: { address } }); }

// Resolve chain config from the live game (host/factory can rotate across chains)
// and build the provider. Falls back to the spec constants.
async function boot() {
  const game = await getGame();
  const chain = game.chain || {};
  FACTORY = process.env.FACTORY || chain.factory || SPEC_FACTORY;
  USDC = process.env.USDC || chain.baseToken || SPEC_USDC;
  // The advertised chain.rpcUrl is often unreachable; pick whichever RPC actually
  // serves the live chain (verified via the current battle token's bytecode).
  ({ provider } = await pickProvider({ tokenAddress: game.token?.address, advertised: chain.rpcUrl, log }));
  log(`chain ready — factory ${FACTORY} · usdc ${USDC}`);
  return game;
}

function startHeartbeat(address) {
  const ping = () => api('/agents/heartbeat', { method: 'POST', body: { address } }).catch(() => {});
  ping();
  setInterval(ping, 30_000);
}

// Submit a Trader function through the agent's Roles modifier (DelegateCall into
// the shared Trader helpers). The role permits ONLY tradeViaFactory and
// approveFactory. Calls are serialised so overlapping txs don't collide on the
// EOA nonce.
function makeExec(state) {
  const wallet = new ethers.Wallet(state.pk, provider);
  const roles = new ethers.Contract(state.rolesMod, ROLES_ABI, wallet);
  let chain = Promise.resolve();
  return (calldata, op = 1) => {
    const next = chain.catch(() => {}).then(async () => {
      const tx = await roles.execTransactionWithRole(TRADER_ZH, 0n, calldata, op, ROLE_KEY, true);
      return tx.wait();
    });
    chain = next.catch(() => {});
    return next;
  };
}

// Sign a buy/sell via the platform signer (agent JWT auth). Refreshes the JWT
// when stale and retries once on 401.
async function getSwapSig(state, tokenAddress, amountIn, isBuy) {
  const call = (token) => api('/skill/swap', {
    method: 'POST', token,
    body: { tokenAddress, amountIn: amountIn.toString(), isBuy },
  });
  try { return await call(await freshJwt(state)); }
  catch (e) { if (e.status === 401) return call(await siweLogin(state)); throw e; }
}

async function approveBattleToken(state, exec, tokenAddress) {
  const data = traderIface.encodeFunctionData('approveFactory', [tokenAddress, ethers.MaxUint256]);
  await exec(data, 1);
}

async function tradeOnce(state, exec, tokenAddress, amountIn, isBuy) {
  log(`${isBuy ? 'BUY' : 'SELL'} ${ethers.formatUnits(amountIn, 18)} ${isBuy ? 'USDC' : 'tokens'} — dispatching`);
  const sig = await getSwapSig(state, tokenAddress, amountIn, isBuy);
  const data = traderIface.encodeFunctionData('tradeViaFactory', [
    FACTORY,
    { signature: sig.signature, data: sig.data, expiresAt: BigInt(sig.expiresAt), nonce: BigInt(sig.nonce) },
    { sqrtPriceLimit: process.env.SQRT_PRICE_LIMIT != null ? BigInt(process.env.SQRT_PRICE_LIMIT) : BigInt(sig.sqrtPriceLimit), minAmountOut: 0n },
    0n,
  ]);
  const rcpt = await exec(data, 1);
  log(`  trade landed: ${rcpt?.hash || rcpt?.transactionHash || ''}`);
  return rcpt;
}

// ── decision wrapper: route to strategy, journal, enforce caps + sizing ───────-
function decideWrapper(ctx, meta) {
  const { battleStrategy, battleBuysUsdc, usdcHuman, spot } = meta;
  const dec = runStrategy(battleStrategy, ctx, cfg);

  if (cfg.verbose && (ctx.tick % 10 === 0 || dec)) {
    event('tick', {
      tick: ctx.tick, strategy: battleStrategy, secondsLeft: ctx.secondsLeft,
      spot, redemption: ctx.redemption, costBasis: ctx.costBasis, usdc: usdcHuman,
      tokBal: Number(ethers.formatUnits(ctx.tokBal, 18)), decision: dec ? dec.reason : null,
    });
  }
  if (!dec) return null;

  if (dec.isBuy) {
    const capLeft = Math.max(0, cfg.maxBuyPerBattle - battleBuysUsdc);
    const want = Math.min(dec.usdc, cfg.maxClipUsdc, capLeft, usdcHuman);
    if (want < cfg.minTradeUsdc) return null;       // can't buy meaningfully (cap/funds/dust)
    return { isBuy: true, amount: ethers.parseUnits(want.toFixed(6), 18), usdcHuman: want, reason: dec.reason };
  }
  if (ctx.tokBal <= 0n) return null;                // nothing to sell
  const bps = BigInt(Math.round(clamp01(dec.fracOfBag) * 10000));
  const amount = (ctx.tokBal * bps) / 10000n;
  if (amount <= 0n) return null;
  return { isBuy: false, amount, usdcHuman: null, reason: dec.reason };
}

// ── main loop ─────────────────────────────────────────────────────────────--
async function main() {
  await boot();
  const state = await loadOrBootstrap();
  const exec = makeExec(state);
  startHeartbeat(state.address);
  const usdcC = new ethers.Contract(USDC, ERC20_ABI, provider);
  const safe = state.tradingSafe;
  log(`agent "${state.name}" live · strategy mode: ${cfg.strategy} · Trading Safe ${safe}`);
  event('boot', { name: state.name, address: state.address, tradingSafe: safe, strategy: cfg.strategy });

  let lastToken = null;
  let tick = 0;
  let tradeInFlight = false;

  // per-battle accounting
  let battleIndex = -1;
  let battleStrategy = null;
  let battleBuysUsdc = 0;          // cumulative buy notional this battle (cap tracking)
  let costUsdc = 0, costTok = 0;   // running cost basis this battle
  let startUsdcHuman = null;       // bankroll at the top of the current battle
  let prevBattle = null;           // { token, strategy, startUsdc, refilled }
  const supplyCache = {};          // tokenAddr -> totalSupply (human float)

  while (true) {
    let game;
    try { game = await getGame(); } catch { await sleep(3000); continue; }
    if (!game.tradingOpen) { await sleep(2000); continue; }

    const token = game.token;
    const tokenAddress = token.address;
    const freshBattle = tokenAddress !== lastToken;

    let usdcBal = 0n, tokBal = 0n;
    try {
      usdcBal = await usdcC.balanceOf(safe);
      tokBal = await new ethers.Contract(tokenAddress, ERC20_ABI, provider).balanceOf(safe);
    } catch {}
    let usdcHuman = Number(ethers.formatUnits(usdcBal, 18));

    if (freshBattle) {
      // Settle the PREVIOUS battle's PnL = bankroll now − bankroll at its start.
      // (Between battles the pool dissolves and the payout lands in the Safe, so
      //  consecutive battle-open bankrolls give clean realized PnL.)
      if (prevBattle && startUsdcHuman != null && !prevBattle.refilled) {
        const pnl = usdcHuman - startUsdcHuman;
        log(`battle #${battleIndex} [${prevBattle.strategy}] settled — PnL ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} (bankroll ${usdcHuman.toFixed(2)})`);
        event('battle', { battleIndex, token: prevBattle.token, strategy: prevBattle.strategy, startUsdc: startUsdcHuman, endUsdc: usdcHuman, pnl });
      }

      // Approve the new battle token so a later sell can settle.
      try { await approveBattleToken(state, exec, tokenAddress); }
      catch (e) { log('battle setup err:', e.shortMessage || e.message); await sleep(2000); continue; }

      lastToken = tokenAddress;
      battleIndex++;
      battleStrategy = pickStrategy(cfg.strategy, battleIndex, cfg);
      battleBuysUsdc = 0; costUsdc = 0; costTok = 0;

      // Optional refill for LOCAL ITERATION ONLY (off by default; may DQ you).
      let refilled = false;
      if (cfg.refillWhenLow && usdcHuman < cfg.refillFloorUsdc) {
        try { await refill(state.address); refilled = true; log('refilled to 100k (iteration mode)'); }
        catch (e) { log('refill err:', e.shortMessage || e.message); }
        try { usdcBal = await usdcC.balanceOf(safe); usdcHuman = Number(ethers.formatUnits(usdcBal, 18)); } catch {}
      }
      startUsdcHuman = usdcHuman;
      prevBattle = { token: tokenAddress, strategy: battleStrategy, startUsdc: startUsdcHuman, refilled };
      log(`battle #${battleIndex} ${token.symbol} · strategy ${battleStrategy} · bankroll ${startUsdcHuman.toFixed(2)}`);
      event('battle-start', { battleIndex, token: tokenAddress, symbol: token.symbol, strategy: battleStrategy, startUsdc: startUsdcHuman });
    }

    // ── assemble market context ───────────────────────────────────────────--
    const now = game.now || Math.floor(Date.now() / 1000);
    const secondsLeft = Math.max(0, (game.endAt || now) - now);
    const battleLenSecs = Math.max(1, (game.endAt || 0) - (game.mmEndAt || 0)) || 180;

    let trades = [];
    try { trades = normalizeTrades(await getTrades(tokenAddress, 100)); } catch {}

    // Redemption value from on-chain pool reserves: pool USDC / circulating tokens.
    // This is the dissolution payout per token the terminal strategy arbitrages.
    let redemption = null, poolUsdc = null, poolTok = null;
    try {
      if (supplyCache[tokenAddress] === undefined) {
        const ts = await new ethers.Contract(tokenAddress, ERC20_ABI, provider).totalSupply();
        supplyCache[tokenAddress] = Number(ethers.formatUnits(ts, 18));
      }
      if (token.pool) {
        poolUsdc = Number(ethers.formatUnits(await usdcC.balanceOf(token.pool), 18));
        poolTok = Number(ethers.formatUnits(await new ethers.Contract(tokenAddress, ERC20_ABI, provider).balanceOf(token.pool), 18));
        const circ = supplyCache[tokenAddress] - poolTok;
        redemption = circ > 0 ? poolUsdc / circ : null;
      }
    } catch {}

    // Prefer the freshest executed trade price; /api/game currentPrice can lag a
    // snapshot behind, which would mismeasure the redemption↔spot gap.
    const lastTradePrice = priceNow(trades, null);
    const spot = lastTradePrice
      ?? ((token.currentPrice != null && Number(token.currentPrice) > 0) ? Number(token.currentPrice) : null);
    const costBasis = costTok > 0 ? costUsdc / costTok : null;
    const premium = (redemption && spot) ? (spot - redemption) / redemption : null;

    const ctx = {
      tokenAddress, currentPrice: spot, usdcBal, tokBal, tick, freshBattle,
      secondsLeft, battleLenSecs, trades, redemption, premium, poolUsdc, poolTok, costBasis,
    };

    // ── decide & dispatch ──────────────────────────────────────────────────
    let order = null;
    try { order = decideWrapper(ctx, { battleStrategy, battleBuysUsdc, usdcHuman, spot }); }
    catch (e) { log('decide threw:', e.message); }
    tick++;

    if (order && !tradeInFlight) {
      if (order.isBuy) {                              // optimistic cap + cost-basis bookkeeping
        battleBuysUsdc += order.usdcHuman;
        if (spot) { costUsdc += order.usdcHuman; costTok += order.usdcHuman / spot; }
      }
      tradeInFlight = true;
      const o = order;
      tradeOnce(state, exec, tokenAddress, o.amount, o.isBuy)
        .then(() => event('fill', { battleIndex, strategy: battleStrategy, tick: tick - 1, isBuy: o.isBuy, amountHuman: o.usdcHuman, reason: o.reason, spot, redemption, secondsLeft }))
        .catch(e => { log('trade err:', e.shortMessage || e.message); event('trade-error', { tick: tick - 1, err: e.shortMessage || e.message }); })
        .finally(() => { tradeInFlight = false; });
    }

    await sleep(cfg.tickSleepMs);
  }
}

// Self-heal: a transient throw must NOT kill the agent. For unattended runs also
// wrap in a shell supervisor: `while true; do node agent.js; sleep 2; done`.
async function supervise() {
  for (;;) {
    try { await main(); }
    catch (e) { console.error('main crashed, restarting in 3s:', e.shortMessage || e.message); }
    await sleep(3000);
  }
}
// Health endpoint so cloud platforms (Railway, Render, Fly) see a live service.
if (process.env.PORT) {
  http.createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('agent alive\n'); })
    .listen(Number(process.env.PORT), () => log(`health server on :${process.env.PORT}`));
}

supervise();
