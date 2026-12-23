// The board follows Orca's language: Korean in a Korean Orca, English everywhere else.
let korean = false

/** `locale` is a BCP-47 tag. The worker cannot ask Orca for it, so each request brings it. */
export function setLang(locale: string): void {
  korean = /^ko\b/i.test(locale)
}

export const t = (english: string, inKorean: string): string => (korean ? inKorean : english)

/** "1 file", "2 files" */
export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
