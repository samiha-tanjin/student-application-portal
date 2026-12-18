// vercel.js
import { routes } from '@vercel/config/v1';

export const config = {
  framework: 'nextjs',
  rewrites: [
    routes.rewrite('/api/(.*)', 'https://backend.example.com/$1'),
  ],
};   