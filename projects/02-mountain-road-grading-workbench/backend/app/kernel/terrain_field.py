from __future__ import annotations

import numpy as np
from scipy.interpolate import LinearNDInterpolator
from scipy.spatial import Delaunay, cKDTree

from app.kernel.schema import TerrainGridData


class ContinuousTerrainField:
    """Continuous differentiable elevation field built from cleaned GC200 survey points.

    Uses exact Delaunay piecewise-linear TIN interpolation inside the convex hull and
    gracefully falls back to inverse-distance-weighted (IDW) k-NN outside the hull.
    """

    def __init__(self, points_xyz: np.ndarray):
        if points_xyz.ndim != 2 or points_xyz.shape[1] != 3 or len(points_xyz) < 4:
            raise ValueError("Need at least 4 valid (x, y, z) terrain points.")

        # Deduplicate coincident XY survey points by averaging Z
        rounded_xy = np.round(points_xyz[:, :2], 3)
        _, inv, counts = np.unique(rounded_xy, axis=0, return_inverse=True, return_counts=True)
        if len(counts) < len(points_xyz):
            uniq_x = np.bincount(inv, weights=points_xyz[:, 0]) / counts
            uniq_y = np.bincount(inv, weights=points_xyz[:, 1]) / counts
            uniq_z = np.bincount(inv, weights=points_xyz[:, 2]) / counts
            pts = np.column_stack([uniq_x, uniq_y, uniq_z])
        else:
            pts = points_xyz.astype(np.float64, copy=False)

        self.points = pts
        self.xy = pts[:, :2]
        self.z = pts[:, 2]
        self._tri = Delaunay(self.xy)
        self._lin_interp = LinearNDInterpolator(self._tri, self.z)
        self._kdtree = cKDTree(self.xy)

    def sample_z(self, x: float, y: float) -> float:
        val = self._lin_interp(x, y)
        if np.isfinite(val):
            return float(val)
        return float(self._idw_single(x, y))

    def _idw_single(self, x: float, y: float, k: int = 6) -> float:
        k_eff = min(k, len(self.z))
        dists, idxs = self._kdtree.query([x, y], k=k_eff)
        dists = np.atleast_1d(dists)
        idxs = np.atleast_1d(idxs)
        if dists[0] < 1e-6:
            return float(self.z[idxs[0]])
        w = 1.0 / (dists ** 2)
        return float(np.sum(w * self.z[idxs]) / np.sum(w))

    def sample_z_array(self, coords_xy: np.ndarray) -> np.ndarray:
        coords_xy = np.asarray(coords_xy, dtype=np.float64)
        if coords_xy.size == 0:
            return np.empty(0, dtype=np.float64)
        vals = self._lin_interp(coords_xy[:, 0], coords_xy[:, 1])
        nan_mask = ~np.isfinite(vals)
        if np.any(nan_mask):
            k_eff = min(6, len(self.z))
            dists, idxs = self._kdtree.query(coords_xy[nan_mask], k=k_eff)
            dists = np.atleast_2d(dists)
            idxs = np.atleast_2d(idxs)
            eps = 1e-6
            w = 1.0 / np.maximum(dists, eps) ** 2
            idw_vals = np.sum(w * self.z[idxs], axis=1) / np.sum(w, axis=1)
            vals[nan_mask] = idw_vals
        return vals

    def sample_gradient(self, x: float, y: float, h: float = 1.0) -> tuple[float, float]:
        zx1 = self.sample_z(x + h, y)
        zx0 = self.sample_z(x - h, y)
        zy1 = self.sample_z(x, y + h)
        zy0 = self.sample_z(x, y - h)
        return ((zx1 - zx0) / (2.0 * h), (zy1 - zy0) / (2.0 * h))

    def build_grid(
        self,
        x_min: float,
        x_max: float,
        y_min: float,
        y_max: float,
        step_m: float = 6.0,
    ) -> TerrainGridData:
        nx = max(16, int(round((x_max - x_min) / step_m)) + 1)
        ny = max(16, int(round((y_max - y_min) / step_m)) + 1)
        # Cap grid resolution for snappy JSON transfer & 60fps Three.js mesh
        if nx > 280:
            nx = 280
        if ny > 240:
            ny = 240

        xs = np.linspace(x_min, x_max, nx)
        ys = np.linspace(y_min, y_max, ny)
        gx, gy = np.meshgrid(xs, ys)
        pts = np.column_stack([gx.ravel(), gy.ravel()])
        gz = self.sample_z_array(pts)
        gz_rounded = np.round(gz, 2)

        return TerrainGridData(
            nx=nx,
            ny=ny,
            x_min=round(float(x_min), 2),
            x_max=round(float(x_max), 2),
            y_min=round(float(y_min), 2),
            y_max=round(float(y_max), 2),
            z_min=round(float(np.min(gz_rounded)), 2),
            z_max=round(float(np.max(gz_rounded)), 2),
            step_m=round(float((x_max - x_min) / max(nx - 1, 1)), 2),
            z_values=gz_rounded.tolist(),
        )
