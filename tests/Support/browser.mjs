import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

export function launch() {
  const choices = [process.env.BROWSER_PATH, chromium.executablePath(),
    `${process.env.ProgramFiles}/Google/Chrome/Application/chrome.exe`,
    `${process.env['ProgramFiles(x86)']}/Microsoft/Edge/Application/msedge.exe`,
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const executablePath = choices.find(candidate => candidate && existsSync(candidate));
  if (!executablePath) throw new Error('Install Chromium with npx playwright-core install chromium, or set BROWSER_PATH');
  return chromium.launch({ executablePath, headless: true });
}

export function monitor(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return errors;
}
