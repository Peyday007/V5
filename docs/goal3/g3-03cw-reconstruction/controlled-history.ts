// No history can be admitted from absent data; make any accidental call fatal.
export function acquireMarketHistory(){ throw new Error('blocked history IO'); }
export function historyEvidence(){ throw new Error('blocked history IO'); }
