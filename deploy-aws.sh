#!/bin/bash
# ==============================================================================
# Iris Automated Deployment Script for AWS Free Tier (EC2 Ubuntu 24.04 / 22.04)
# ==============================================================================

set -euo pipefail
cd "$(dirname "$0")"
for file in /etc/iris/tls/fullchain.pem /etc/iris/tls/privkey.pem; do
    sudo test -s "$file" || { echo "Supply TLS file $file before deploying." >&2; exit 1; }
done
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
    echo "Install Node.js 22 or 24 before deploying." >&2
    exit 1
fi

echo "🚀 [1/7] Allocating 2GB Swap Memory (prevents OOM on t2.micro/t3.micro)..."
if [ ! -f /swapfile ]; then
    sudo fallocate -l 2G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
    sudo swapon /swapfile
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
    echo "✅ Swap memory configured."
else
    echo "ℹ️ Swap file already exists. Skipping."
fi

echo "📦 [2/7] Installing Nginx, MySQL, and dependencies..."
sudo apt-get update -y
sudo apt-get install -y ca-certificates curl gnupg git nginx mysql-server python3-venv

echo "Node Version: $(node -v)"
echo "NPM Version: $(npm -v)"

# Install PM2 globally
sudo npm install -g pm2

echo "🗄️ [3/7] Configuring MySQL Database & Dedicated iris_user..."
sudo systemctl start mysql
sudo systemctl enable mysql

if [ -e backend/.env ]; then
  echo "Preserving existing backend/.env and database credentials."
else
DB_PASSWORD=$(openssl rand -hex 32)
# Create database and dedicated user 'iris_user' with full privileges on Iris
sudo mysql <<SQL
CREATE DATABASE IF NOT EXISTS Iris CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'iris_user'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
GRANT ALL PRIVILEGES ON Iris.* TO 'iris_user'@'localhost';
SQL
echo "✅ MySQL database and user initialized."

# Write backend environment file
echo "📝 Writing backend/.env configuration..."
(umask 077
cat << EOF > backend/.env
PORT=3001
DB_HOST=localhost
DB_USER=iris_user
DB_PASSWORD=${DB_PASSWORD}
DB_NAME=Iris

EOF
)
fi

echo "⚙️ [4/7] Building Backend..."
cd backend
# Ubuntu releases without Python 3.13 can use a managed interpreter.
if ! command -v uv >/dev/null && ! python3.13 -c 'import ensurepip' 2>/dev/null; then
    python3 -m venv .uv-tools
    .uv-tools/bin/python -m pip install uv==0.13.9
    export PATH="$PWD/.uv-tools/bin:$PATH"
fi
sh setup.sh
cd ..

echo "🎨 [5/7] Building Frontend (Vite SPA)..."
cd frontend
npm ci
npm run build
cd ..

echo "🌐 [6/7] Deploying frontend static assets to Nginx..."
sudo install -d -m 0755 /var/www/iris
sudo cp -r frontend/dist/assets /var/www/iris/
sudo install -m 0644 frontend/dist/sw.js /var/www/iris/sw.js
sudo install -m 0644 frontend/dist/index.html /var/www/iris/index.html

echo "🔧 Configuring Nginx..."
sudo cp nginx.conf /etc/nginx/sites-available/default
sudo nginx -t
sudo systemctl restart nginx
sudo systemctl enable nginx

echo "⚡ [7/7] Starting/Restarting Backend with PM2..."
if pm2 describe iris-backend >/dev/null 2>&1; then pm2 delete iris-backend; fi
pm2 start ecosystem.config.cjs
pm2 save
echo "Use pm2 startup to review and configure boot persistence."

echo "================================================================================"
echo "🎉 DEPLOYMENT COMPLETE!"
echo "Access Iris using the HTTPS hostname on your certificate."
echo "Backend is managed via PM2: 'pm2 status' / 'pm2 logs'"
echo "================================================================================"
