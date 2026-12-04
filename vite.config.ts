import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Publicado em https://nfm-lab.github.io/mm-crm/
export default defineConfig({ plugins: [react()], base: "/mm-crm/" });
