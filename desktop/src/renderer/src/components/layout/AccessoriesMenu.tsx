import { Files, Globe2, PackageOpen, SquareTerminal } from 'lucide-react'
import type { AccessoryOpenInput } from '@shared/accessories'
import { DevScopeIcon } from '@/components/ui/DevScopeIcon'
import { AppSubmenu, type AppSubmenuItem } from './AppSubmenu'

export function AccessoriesMenu({ onOpen }: { onOpen: (input: AccessoryOpenInput) => void }) {
    const items: AppSubmenuItem[] = [
        { id: 'browser', label: 'Browser', icon: <Globe2 size={15} />, onSelect: () => onOpen({ kind: 'browser' }) },
        { id: 'terminal', label: 'Terminal', icon: <SquareTerminal size={15} />, onSelect: () => onOpen({ kind: 'terminal' }) },
        { id: 'files', label: 'File Explorer', icon: <Files size={15} />, onSelect: () => onOpen({ kind: 'files' }) },
        { id: 'devscope', label: 'DevScope', icon: <DevScopeIcon size={15} />, onSelect: () => onOpen({ kind: 'devscope' }) }
    ]
    return <AppSubmenu label="Accessories" icon={<PackageOpen size={14} />} items={items} />
}
