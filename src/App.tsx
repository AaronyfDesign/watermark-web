import { Route, Routes } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { EditorPage } from './pages/EditorPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { StyleGalleryPage } from './pages/StyleGalleryPage'
import { getStyleEditorPath, styleRegistry } from './styles/registry'
import type { StyleRegistry } from './styles/registry'

export function App({ registry = styleRegistry }: { readonly registry?: StyleRegistry }) {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<StyleGalleryPage registry={registry} />} />
        {registry.styles.map((style) => (
          <Route key={style.id} path={getStyleEditorPath(style)} element={<EditorPage style={style} />} />
        ))}
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}
