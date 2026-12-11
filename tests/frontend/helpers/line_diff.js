// Unified line diff for saved-document evidence. No platform executable required.
function lineDiff(before, after, beforeName, afterName) {
    if (before === after) return '';
    const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
    const a = lines(before), b = lines(after);
    const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
        rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    const ops = []; let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { ops.push([' ', a[i++]]); j++; }
        else if (i < a.length && (j === b.length || rows[i + 1][j] >= rows[i][j + 1])) ops.push(['-', a[i++]]);
        else ops.push(['+', b[j++]]);
    }
    const ranges = [];
    for (let k = 0; k < ops.length; k++) if (ops[k][0] !== ' ') {
        const start = Math.max(0, k - 1), end = Math.min(ops.length, k + 2), last = ranges.at(-1);
        if (last && start <= last[1]) last[1] = end; else ranges.push([start, end]);
    }
    let output = `--- ${beforeName}\n+++ ${afterName}\n`;
    for (const [start, end] of ranges) {
        const prior = ops.slice(0, start), block = ops.slice(start, end);
        const oldStart = prior.filter(o => o[0] !== '+').length, newStart = prior.filter(o => o[0] !== '-').length;
        const oldCount = block.filter(o => o[0] !== '+').length, newCount = block.filter(o => o[0] !== '-').length;
        output += `@@ -${oldStart + (oldCount ? 1 : 0)},${oldCount} +${newStart + (newCount ? 1 : 0)},${newCount} @@\n`;
        for (const [kind, line] of block) output += kind + line + (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n');
    }
    return output;
}
module.exports = { lineDiff };
