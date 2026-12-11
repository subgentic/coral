// Accumulate failing labels without logging, coercing, or throwing.
module.exports = failures => (ok, what) => { if (!ok) failures.push(what); };
