/** `vite preview` behaving like the production proxy, so the journeys run under its policy. */
import { defineConfig, mergeConfig } from 'vite';
import app from '../apps/admin-web/vite.config.js';
import { proxyHeaders } from './support/proxy-headers.js';

export default mergeConfig(app, defineConfig({ preview: { headers: proxyHeaders() } }));
