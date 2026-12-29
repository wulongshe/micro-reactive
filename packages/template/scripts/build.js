const compressing = require('compressing');
const fs = require('fs');
const path = require('path');

const publicPath = path.resolve(__dirname, '../public');
const distPath = path.resolve(__dirname, '../dist');

const FORBIDDEN_TEMPLATE_DIRS = ['node_modules', 'dist'];

fs.existsSync(distPath) || fs.mkdirSync(distPath, { recursive: true });

const moduleDirs = fs
  .readdirSync(publicPath, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));

Promise.all(
  moduleDirs.map((moduleEntry) => {
    const name = moduleEntry.name;
    const sourceModulePath = path.join(publicPath, name);
    const distModulePath = path.join(distPath, name);
    fs.existsSync(distModulePath) || fs.mkdirSync(distModulePath, { recursive: true });
    const templateDirs = fs
      .readdirSync(sourceModulePath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
    return Promise.all(
      templateDirs.map((templateEntry) => {
        const templateName = templateEntry.name;
        const source = path.join(sourceModulePath, templateName);
        for (const forbidden of FORBIDDEN_TEMPLATE_DIRS) {
          const forbiddenPath = path.join(source, forbidden);
          if (fs.existsSync(forbiddenPath)) {
            throw new Error(
              `Refusing to pack dirty template directory "${source}" containing "${forbidden}". Clean it first.`,
            );
          }
        }
        const target = path.join(distModulePath, `${templateName}.tgz`);
        return compressing.tgz.compressDir(source, target);
      }),
    );
  }),
)
  .then(() => console.log('build success! 🎉'))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
