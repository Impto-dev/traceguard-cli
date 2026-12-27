import { checkFixes } from './fixes.ts'

checkFixes((name) => !/^(codex|antigravity)/.test(name), 'linux')
