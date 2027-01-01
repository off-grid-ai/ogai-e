// Which offered tool a model meant. Small models reach for names from their training, so a near miss still counts.

/** Names models use for these tools. Keys are in the form `plain` gives. Used only for a tool offered right now. */
const ALIASES: Readonly<Record<string, string>> = {
  search: 'web_search',
  google: 'web_search',
  googlesearch: 'web_search',
  bingsearch: 'web_search',
  duckduckgo: 'web_search',
  internetsearch: 'web_search',
  searchweb: 'web_search',
  searchinternet: 'web_search',
  fetch: 'read_url',
  fetchurl: 'read_url',
  webfetch: 'read_url',
  browse: 'read_url',
  readpage: 'read_url',
  readwebpage: 'read_url',
  fetchpage: 'read_url',
  getpage: 'read_url',
  visit: 'read_url',
  datetime: 'get_datetime',
  currenttime: 'get_datetime',
  currentdatetime: 'get_datetime',
  getcurrenttime: 'get_datetime',
  getdate: 'get_datetime',
  gettime: 'get_datetime',
  calc: 'calculator',
  calculate: 'calculator',
  math: 'calculator'
};

/** A name without its namespace, in lower case, letters and digits only. */
function plain(name: string): string {
  const own = name.split(/[.:/]/).pop() ?? name;
  return own.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The offered tool a name means: the same name, the same but for its namespace, case or punctuation
 *  (`functions.web_search`, `webSearch`), or a common alias (`search`). Undefined when it means none of them. */
export function offeredTool(name: string, offered: readonly string[]): string | undefined {
  if (offered.includes(name)) return name;
  const wanted = plain(name);
  const same = wanted ? offered.find(tool => plain(tool) === wanted) : undefined;
  const alias = Object.hasOwn(ALIASES, wanted) ? ALIASES[wanted] : undefined;
  return same ?? (alias && offered.includes(alias) ? alias : undefined);
}

/** The same, with a name that means no offered tool given back as it is. */
export const resolveToolName = (name: string, offered: readonly string[]): string => offeredTool(name, offered) ?? name;
