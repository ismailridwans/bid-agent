// chain.js — resolve a WORKING RPC by probing candidates.
//
// Why this exists: /api/game advertises chain.rpcUrl = http://alpha.creator.bid:8545,
// which is currently unreachable (port 8545 refused). The spec's IP
// http://5.161.35.78:8545 actually serves the chain. Rather than hardcode either
// (the host rotates between chains), we probe each candidate and select the one
// where the CURRENT battle token has bytecode — i.e. the live chain. Override
// anytime with RPC=http://host:port.
import { ethers } from 'ethers';

export const SPEC_RPC = 'http://5.161.35.78:8545';
export const SPEC_FACTORY = '0xE841bCA5A85C76FA667a968C4fe817Ffa2E220e7';
export const SPEC_USDC = '0xed38c197b319fdc067f4c3fb58eec1a733a36cf4';
export const CHAIN_ID = 42069;

const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('timeout')), ms))]);

export async function pickProvider({ tokenAddress, advertised, log = () => {} }) {
  const candidates = [...new Set([process.env.RPC, SPEC_RPC, advertised].filter(Boolean))];
  for (const rpc of candidates) {
    try {
      const p = new ethers.JsonRpcProvider(rpc, CHAIN_ID, { staticNetwork: true });
      // If we know the live token, require its bytecode to be present here — that
      // uniquely identifies the right chain even if multiple RPCs respond.
      const ok = tokenAddress
        ? await withTimeout(p.getCode(tokenAddress), 4000).then(c => c && c !== '0x')
        : await withTimeout(p.getBlockNumber(), 4000).then(() => true);
      if (ok) { log(`rpc selected: ${rpc}`); return { provider: p, rpc }; }
      log(`rpc ${rpc}: not the live chain — skip`);
      try { p.destroy?.(); } catch {}
    } catch (e) { log(`rpc ${rpc}: ${e.shortMessage || e.message}`); }
  }
  log(`no working RPC found; defaulting to ${SPEC_RPC}`);
  return { provider: new ethers.JsonRpcProvider(SPEC_RPC, CHAIN_ID, { staticNetwork: true }), rpc: SPEC_RPC };
}
