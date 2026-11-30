import { Parser } from 'htmlparser2';
import { compare, gateNames, sorted } from './contracts';
import type { Evidence, GateName, Page, PageRef } from './contracts';

const headings: Record<GateName, RegExp> = {
  architecture: /\b(?:architecture|ADRs?)\b/i,
  verification: /\b(?:verification|test[\s-]+plan|smoke[\s-]+checks?)\b/i,
  rollback: /\b(?:roll[\s-]?back|back[\s-]?out|recovery[\s-]+plan)\b/i,
};

export function inspectStorage(storage: string): Set<GateName> {
  const found = new Set<GateName>();
  const sections: { level: number; gates: GateName[] }[] = [];
  let heading: { level: number; text: string } | undefined;
  let hidden = 0;
  let body = '';
  const block = /^(?:p|div|li|br|td|th|blockquote|tr|hr|h[1-6])$/;
  function finishBody() {
    const content = body.replace(/\b(?:TBD|TODO|N\/A|none|placeholder)\b/gi, '');
    if (/[\p{L}\p{N}]/u.test(content))
      for (const section of sections) for (const gate of section.gates) found.add(gate);
    body = '';
  }
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (
          hidden ||
          ['pre', 'code', 'script', 'style', 'ac:parameter', 'ac:plain-text-body', 'ac:placeholder'].includes(
            name
          ) ||
          (name === 'ac:structured-macro' && attrs['ac:name']?.toLowerCase() === 'code')
        ) {
          hidden++;
          return;
        }
        if (block.test(name)) finishBody();
        if (/^h[1-6]$/.test(name)) {
          const level = Number(name[1]);
          while (sections.length && sections[sections.length - 1].level >= level) sections.pop();
          heading = { level, text: '' };
        }
      },
      ontext(text) {
        if (hidden) return;
        if (heading) {
          heading.text += text;
          return;
        }
        body += text;
      },
      onclosetag(name) {
        if (hidden) {
          hidden--;
          return;
        }
        if (block.test(name)) finishBody();
        if (heading && name === `h${heading.level}`) {
          const title = heading.text.replace(/\s+/g, ' ').trim();
          sections.push({ level: heading.level, gates: gateNames.filter((g) => headings[g].test(title)) });
          heading = undefined;
        }
      },
    },
    { decodeEntities: true }
  );
  parser.end(storage);
  finishBody();
  return found;
}

export function auditEvidence(pages: Page[], incompleteReasons: string[] = []): Evidence {
  const inspected: PageRef[] = [];
  const reasons = sorted(incompleteReasons);
  const gates: Evidence['gates'] = {
    architecture: { state: 'GAP', sources: [] },
    verification: { state: 'GAP', sources: [] },
    rollback: { state: 'GAP', sources: [] },
  };
  for (const page of [...new Map(pages.map((p) => [p.id, p])).values()].sort((a, b) => compare(a.id, b.id))) {
    const ref = { id: page.id, title: page.title, version: page.version };
    inspected.push(ref);
    for (const gate of inspectStorage(page.storage)) gates[gate].sources.push(ref);
  }
  for (const g of gateNames)
    gates[g].state = gates[g].sources.length ? 'PASS' : reasons.length ? 'INDETERMINATE' : 'GAP';
  return { gates, inspected, reasons };
}
