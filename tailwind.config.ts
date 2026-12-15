import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    container: { center: true, padding: '1.25rem', screens: { '2xl': '1200px' } },
    extend: {
      colors: {
        brand: {
          DEFAULT: '#FF5A00',
          orange: '#FF5A00',
          orange2: '#FF8A00',
          yellow: '#FFC000',
          black: '#101010',
          bg: '#F6F6F6',
          muted: '#777777',
        },
      },
      fontFamily: {
        display: ['"Plus Jakarta Sans"', 'Inter', 'system-ui', 'sans-serif'],
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
      backgroundImage: {
        'go-gradient': 'linear-gradient(135deg, #FFC000, #FF5A00)',
      },
      boxShadow: {
        soft: '0 8px 30px -12px rgba(16,16,16,0.18)',
        lift: '0 18px 50px -20px rgba(255,90,0,0.55)',
      },
      borderRadius: { '4xl': '2rem' },
      keyframes: {
        radar: { '0%': { transform: 'scale(0.2)', opacity: '0.8' }, '100%': { transform: 'scale(2.6)', opacity: '0' } },
        shimmer: { '0%': { backgroundPosition: '-200% 0' }, '100%': { backgroundPosition: '200% 0' } },
      },
      animation: {
        radar: 'radar 2.4s cubic-bezier(0.2,0.6,0.3,1) infinite',
        shimmer: 'shimmer 1.6s linear infinite',
      },
    },
  },
  plugins: [animate],
} satisfies Config;
