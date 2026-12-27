// Prints the report for a made-up sample: node test/show.ts claudeRisky
import { scan } from '../src/scan.ts'
import { textReport } from '../src/terminal.ts'
import { machine, samples } from './samples.ts'

const name = (process.argv[2] ?? 'claudeRisky') as keyof typeof samples
process.stdout.write(textReport(scan(machine(samples[name]).context), { colour: false, width: 100 }))
