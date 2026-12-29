const yargs = require('yargs');
const inquirer = require('inquirer');
const { getNames } = require('micro-reactive-template');

const VALID_PROJECT_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

module.exports = class Command {
  /**
   * Validates that `val` is a safe lowercase npm package name (`my-app` or `@scope/my-app`)
   * without `.` / `..` path traversal segments.
   *
   * @param {string} val
   * @returns {true | string}
   */
  static validateProjectName(val) {
    if (typeof val !== 'string' || !VALID_PROJECT_NAME_RE.test(val) || val.includes('..')) {
      return 'project name must be a valid lowercase npm package name (e.g. my-app or @scope/my-app, without "..")';
    }
    return true;
  }

  /**
   * @param {string[]} [rawArgs]
   * @param {{ exitProcess?: boolean }} [options]
   */
  static async create(rawArgs = process.argv.slice(2), { exitProcess = true } = {}) {
    return new Promise((resolve, reject) => {
      let commandEntered = false;
      let settled = false;
      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const cli = yargs(rawArgs)
        .scriptName('micro')
        .exitProcess(exitProcess)
        .command(
          ['create <name>', 'c <name>'],
          'create a new project',
          (cmd) =>
            cmd.positional('name', {
              type: 'string',
              describe: 'project name',
            }),
          async (argv) => {
            commandEntered = true;
            try {
              const { name } = argv;

              const answer1 = await inquirer.prompt([
                {
                  type: 'input',
                  name: 'name',
                  message: 'project name',
                  default: name,
                  validate(val) {
                    return Command.validateProjectName(val);
                  },
                },
                {
                  type: 'list',
                  name: 'frame',
                  message: 'frame language',
                  choices: getNames('frame'),
                },
              ]);

              if (answer1.frame === 'pack') {
                finishResolve({ ...answer1, store: 'none' });
                return;
              }

              const choices = answer1.frame === 'native' ? getNames('store') : ['none', ...getNames('store')];
              const answer2 = await inquirer.prompt([
                {
                  type: 'list',
                  name: 'store',
                  message: 'store type',
                  choices,
                },
              ]);

              finishResolve({ ...answer1, ...answer2 });
            } catch (err) {
              finishReject(err);
            }
          },
        )
        .demandCommand(1, 'Please specify a command (e.g. micro create <name>).')
        .strict()
        .help()
        .fail((msg, err, yargsInstance) => {
          if (!exitProcess) {
            finishReject(err || new Error(msg || 'Invalid CLI arguments'));
            return;
          }
          console.error(yargsInstance.help());
          if (msg || (err && err.message)) {
            console.error(msg || err.message);
          }
          process.exit(1);
        });

      cli.parse();
      if (!commandEntered && !settled) {
        finishResolve(null);
      }
    });
  }

  static async exists() {
    const { cover } = await inquirer
      .prompt([
        {
          type: 'confirm',
          name: 'cover',
          message: 'The project already exists, do you want to overwrite it?',
          default: false,
        },
      ])
      .catch(() => ({ cover: false }));
    return cover;
  }
};
