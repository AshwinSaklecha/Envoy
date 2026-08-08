import { spawn } from 'node:child_process';
import { logger } from '../logger.js';

/**
 * Wrapper around the `webcmd` CLI.
 * Source: https://github.com/agentrhq/webcmd
 *
 * Two modes of operation:
 *   1. Generic browser: `webcmd browser <session> <command>` — works on any URL
 *   2. Site adapters:    `webcmd <site> <command>` — structured, token-efficient commands
 *      for 100+ sites (zepto, blinkit, bigbasket, google, amazon-in, etc.)
 *
 * Site adapters return structured JSON and are much more reliable than raw browser
 * automation because they use pre-built selectors and workflows.
 *
 * @param {object} opts
 * @param {string} opts.session   webcmd browser session name (e.g. 'envoy')
 * @param {string} [opts.bin]     binary name / path
 * @param {(args: string[]) => Promise<{stdout: string, stderr: string, code: number}>} [opts.run]
 */
export function createWebcmdRunner({
  session = 'envoy',
  bin = 'webcmd',
  run = defaultRun,
} = {}) {
  /**
   * Run a generic browser command: `webcmd browser <session> <args...>`
   */
  async function browser(args) {
    const full = ['browser', session, ...args];
    logger.info({ cmd: bin, args: full }, 'webcmd browser');
    const result = await run([bin, ...full]);
    if (result.code !== 0) {
      const err = new Error(
        `webcmd browser failed (exit ${result.code}): ${result.stderr || result.stdout}`
      );
      err.result = result;
      throw err;
    }
    return result.stdout;
  }

  /**
   * Run a site adapter command: `webcmd <site> <command> [args...] -f json`
   * Returns parsed JSON for structured data.
   */
  async function site(siteName, command, args = []) {
    const full = [siteName, command, ...args, '-f', 'json'];
    logger.info({ cmd: bin, args: full }, 'webcmd site');
    const result = await run([bin, ...full]);
    if (result.code !== 0) {
      const err = new Error(
        `webcmd ${siteName} ${command} failed (exit ${result.code}): ${result.stderr || result.stdout}`
      );
      err.result = result;
      throw err;
    }
    try {
      return JSON.parse(result.stdout);
    } catch {
      // Some commands return plain text
      return result.stdout;
    }
  }

  /**
   * Run any arbitrary webcmd command.
   * Useful for commands like `webcmd list` or `webcmd <site> --help`.
   */
  async function raw(args) {
    logger.info({ cmd: bin, args }, 'webcmd raw');
    const result = await run([bin, ...args]);
    if (result.code !== 0) {
      const err = new Error(
        `webcmd failed (exit ${result.code}): ${result.stderr || result.stdout}`
      );
      err.result = result;
      throw err;
    }
    return result.stdout;
  }

  return {
    session,

    // ── Generic browser commands ──
    browser,
    open(url) {
      return browser(['open', url]);
    },
    state() {
      return browser(['state']);
    },
    extract() {
      return browser(['extract']);
    },
    find(query) {
      return browser(['find', String(query)]);
    },
    click(target) {
      const args = Array.isArray(target) ? target : [String(target)];
      return browser(['click', ...args]);
    },
    type(target, text) {
      const args = Array.isArray(target) ? target : [String(target)];
      return browser(['type', ...args, String(text)]);
    },
    fill(target, text) {
      const args = Array.isArray(target) ? target : [String(target)];
      return browser(['fill', ...args, String(text)]);
    },
    /**
     * Capture the page as base64 PNG on stdout. This webcmd build takes no
     * output path, so callers decode and write the file themselves.
     */
    screenshot() {
      return browser(['screenshot']);
    },
    scroll(direction) {
      return browser(['scroll', direction]);
    },
    wait(type, value) {
      const args = ['wait', type];
      if (value != null) args.push(String(value));
      return browser(args);
    },
    keys(key) {
      return browser(['keys', key]);
    },
    select(target, option) {
      return browser(['select', String(target), String(option)]);
    },
    /**
     * Evaluate JavaScript in the browser page and return its stdout.
     *
     * The script is base64-wrapped because commands are spawned through the
     * Windows shell, where cmd.exe consumes `&&`, `||` and friends inside an
     * inline script and corrupts it before webcmd ever sees it.
     *
     * @param {string} script JS expression to evaluate in the page
     */
    evalScript(script) {
      const encoded = Buffer.from(String(script), 'utf8').toString('base64');
      return browser(['eval', `eval(atob('${encoded}'))`]);
    },

    // ── Site adapter commands ──
    site,
    raw,

    /**
     * List available webcmd site adapters and their commands.
     * Useful for Claude to discover what's available.
     */
    async listSites() {
      return raw(['list']);
    },

    /**
     * Get help for a specific site adapter.
     * @param {string} siteName e.g. 'zepto', 'google', 'blinkit'
     */
    async siteHelp(siteName) {
      return raw([siteName, '--help']);
    },
  };
}

/**
 * Quote an argument for the Windows shell.
 *
 * `spawn` with `shell: true` hands the argv to cmd.exe as one string, so a
 * two-word product like "amul milk" arrives as two arguments and the adapter
 * rejects it. Quoting keeps multi-word values intact.
 */
function quoteForShell(arg) {
  const value = String(arg);
  if (!/[\s"]/.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

function defaultRun(argv) {
  return new Promise((resolve) => {
    const [cmd, ...args] = argv;
    const useShell = process.platform === 'win32';
    const child = spawn(cmd, useShell ? args.map(quoteForShell) : args, {
      shell: useShell,
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      resolve({ stdout, stderr: err.message, code: 127 });
    });
    child.on('close', (code) => {
      resolve({ stdout, stderr, code: code ?? 1 });
    });
  });
}
