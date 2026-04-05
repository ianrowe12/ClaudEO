import chalk from 'chalk';

const timestamp = () => new Date().toLocaleTimeString();

export const log = {
  info: (msg: string) => console.log(`${chalk.gray(timestamp())} ${chalk.blue('INFO')}  ${msg}`),
  success: (msg: string) => console.log(`${chalk.gray(timestamp())} ${chalk.green('OK')}    ${msg}`),
  warn: (msg: string) => console.log(`${chalk.gray(timestamp())} ${chalk.yellow('WARN')}  ${msg}`),
  error: (msg: string) => console.error(`${chalk.gray(timestamp())} ${chalk.red('ERROR')} ${msg}`),
  agent: (id: string, msg: string) => console.log(`${chalk.gray(timestamp())} ${chalk.cyan(`[${id}]`)} ${msg}`),
  run: (n: number, msg: string) => console.log(`${chalk.gray(timestamp())} ${chalk.magenta(`Run ${n}`)} ${msg}`),
};
