// The same value is shown to the approver, in history and in the approval copy.
export function privatePlate(input) {
  if (typeof input !== 'string' || input.length > 24 || /[\x00-\x1f\x7f]/.test(input)) return ''
  const plate = input.normalize('NFKC').replace(/\s+/g, '').toUpperCase()
  return /^(?=.*[A-Z0-9])[\u4e00-\u9fffA-Z0-9][\u4e00-\u9fffA-Z0-9·.-]{2,8}[\u4e00-\u9fffA-Z0-9]$/.test(
    plate
  )
    ? plate
    : ''
}
