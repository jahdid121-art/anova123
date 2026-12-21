import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { CartoonCatalogPage } from './pages/CartoonCatalogPage';
import { CartoonDetailPage } from './pages/CartoonDetailPage';
import { CartoonWatchPage } from './pages/CartoonWatchPage';

export function CartoonShell() {
  return (
    <Routes>
      <Route index element={<Navigate to="/cartoon/series" replace />} />
      <Route path="series" element={<CartoonCatalogPage contentType="series" />} />
      <Route path="movies" element={<CartoonCatalogPage contentType="movie" />} />
      <Route path="series/:id" element={<CartoonDetailPage contentType="series" />} />
      <Route path="movies/:id" element={<CartoonDetailPage contentType="movie" />} />
      <Route path="watch/series/:id" element={<CartoonWatchPage contentType="series" />} />
      <Route path="watch/movie/:id" element={<CartoonWatchPage contentType="movie" />} />
      <Route path="*" element={<Navigate to="/cartoon/series" replace />} />
    </Routes>
  );
}
