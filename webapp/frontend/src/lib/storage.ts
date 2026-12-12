/** localStorage / sessionStorage that never throw (private browsing, sandboxed frames, full quota). */
export function load(key: string, session = false): string | null {
  try {
    return (session ? sessionStorage : localStorage).getItem(key);
  } catch {
    return null;
  }
}

export function save(key: string, value: string, session = false): void {
  try {
    (session ? sessionStorage : localStorage).setItem(key, value);
  } catch {
    /* not available here: the setting lasts until the page is closed */
  }
}
