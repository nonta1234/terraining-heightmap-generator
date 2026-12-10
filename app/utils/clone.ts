/** Deep copy of plain data (settings, project values) through JSON: no functions, dates or typed arrays */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
