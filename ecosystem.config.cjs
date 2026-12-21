module.exports = {
  apps: [
    {
      name: 'iris-backend',
      cwd: './backend',
      script: 'server.py',
      interpreter: require('node:path').join(__dirname, 'backend/.venv/bin/python'),
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '500M',
      env: {
        NODE_ENV: 'production',
        PORT: 3001
      }
    }
  ]
};

