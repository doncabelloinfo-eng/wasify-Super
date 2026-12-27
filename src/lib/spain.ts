/** What a Spanish postal code and tax number say on their own. */

/** Province codes as Shopify writes them, by the first two digits of the postal code (01 to 52). */
const PROVINCES = [
  'VI', 'AB', 'A', 'AL', 'AV', 'BA', 'PM', 'B', 'BU', 'CC', 'CA', 'CS', 'CR', 'CO', 'C', 'CU', 'GI', 'GR', 'GU', 'SS', 'H', 'HU', 'J', 'LE', 'L', 'LO',
  'LU', 'M', 'MA', 'MU', 'NA', 'OR', 'O', 'P', 'GC', 'PO', 'SA', 'TF', 'S', 'SG', 'SE', 'SO', 'T', 'TE', 'TO', 'V', 'VA', 'BI', 'ZA', 'Z', 'CE', 'ML',
]

export const provinceCode = (postalCode: string | null | undefined): string | null =>
  /^\d{5}$/.test(postalCode ?? '') ? PROVINCES[Number(postalCode!.slice(0, 2)) - 1] ?? null : null

/** NIF, NIE or company number with the right check letter, tidied up. Null when it cannot be one. */
export function spanishTaxId(input: string | null | undefined): string | null {
  const v = (input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^ES(?=[A-Z0-9]{9}$)/, '')
  const person = v.match(/^([XYZ]?)(\d{7,8})([A-Z])$/)
  if (person && v.length === 9) {
    const n = Number(`${person[1] ? 'XYZ'.indexOf(person[1]) : ''}${person[2]}`)
    return 'TRWAGMYFPDXBNJZSQVHLCKE'[n % 23] === person[3] ? v : null
  }
  const company = v.match(/^([ABCDEFGHJNPQRSUVW])(\d{7})([0-9A-J])$/)
  if (!company) return null
  let sum = 0
  ;[...company[2]].forEach((d, i) => {
    const n = Number(d) * (i % 2 ? 1 : 2)
    sum += Math.floor(n / 10) + (n % 10)
  })
  const control = (10 - (sum % 10)) % 10
  return company[3] === String(control) || company[3] === 'JABCDEFGHI'[control] ? v : null
}
