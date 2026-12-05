export const QUICK_NOTES_PATH = '/notes'

export function quickNotePath(id: string): string {
  return QUICK_NOTES_PATH + '/' + encodeURIComponent(id)
}
