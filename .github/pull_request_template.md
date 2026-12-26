## Summary

- What changed and why?

## Verification Checklist

- [ ] `npm run check:privacy` passes (zero personal paths or secrets)
- [ ] `npm run check:es3` passes (`jsx/host.jsx` remains pure ES3)
- [ ] `npm run check:types` passes with zero errors
- [ ] `npm run build` succeeds under the 250 KB extension bundle budget
- [ ] `npm run test:unit` and `npm run test:e2e` pass with zero console errors or horizontal overflow
- [ ] Tested inside Adobe Premiere Pro (if touching `jsx/host.jsx` or CEP APIs)
