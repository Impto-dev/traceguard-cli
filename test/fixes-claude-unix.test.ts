import { checkFixes } from './fixes.ts'

checkFixes((name) => !name.startsWith('codex'), 'linux')
