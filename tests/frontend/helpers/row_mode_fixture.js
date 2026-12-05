// Existing table behavior suites explicitly exercise the approved Compact desktop layout.
// Phone layouts still use Normal, regardless of the saved preference.
const COMPACT = `(()=>{const set=()=>document.documentElement&&(document.documentElement.dataset.rowSize='compact');if(document.documentElement)set();else new MutationObserver((_,o)=>{if(document.documentElement){set();o.disconnect();}}).observe(document,{childList:true});document.addEventListener('DOMContentLoaded',set);try{localStorage.setItem('coral-row-size','compact')}catch{}})();`;
module.exports = { COMPACT };

