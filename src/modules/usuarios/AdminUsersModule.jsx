/**
 * Módulo de administración de usuarios, asignación de roles, sedes operativas y permisos del sistema.
 */

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Users,
  Building2,
  Layers,
  Plus,
  Trash2,
  Edit2,
  Key,
  Shield,
  Check,
  X,
  Search,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UserX,
  Eye,
  EyeOff,
  Info,
  Tag,
  Database
} from 'lucide-react';
import { userService, findConflictingUser } from './userService';
import { organizationService, resolveAreaObj, normalizeStr } from './organizationService';
import { ModalDialog } from '../../shared/ModalDialog';
import { transitionView, FloatingInput, MarqueeSearchInput, playSuccessSound } from '../../shared';
import { useModalAnimation } from '../../hooks';

export function AdminUsersModule({ currentUser, onBack, onRefresh }) {
  const isRootAdmin = currentUser?.username?.toLowerCase() === 'administrador';
  const hasAdminAccess = isRootAdmin || currentUser?.roles?.includes('admin');

  const [activeTab, setActiveTab] = useState(() => {
    return localStorage.getItem('erp_admin_active_tab') || 'usuarios';
  });

  const TAB_ORDER = ['usuarios', 'sedes', 'areas'];
  const handleSwitchTab = (newTab) => {
    if (newTab === activeTab) return;
    const oldIdx = TAB_ORDER.indexOf(activeTab);
    const newIdx = TAB_ORDER.indexOf(newTab);
    const direction = newIdx >= oldIdx ? 'forward' : 'back';
    transitionView(() => {
      setActiveTab(newTab);
    }, { direction });
  };
  const [isProcessing, setIsProcessing] = useState(false);
  
  const [usersList, setUsersList] = useState([]);
  const [sedesList, setSedesList] = useState([]);
  const [areasList, setAreasList] = useState([]);
  const [searchUser, setSearchUser] = useState('');

  const [isUserModalOpen, setIsUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [userForm, setUserForm] = useState({
    username: '', password: '', confirmPassword: '', nombre: '', sede: '', area: '', roles: ['solicitar'], excluirDestinatario: false
  });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [formError, setFormError] = useState('');

  const [isSedeModalOpen, setIsSedeModalOpen] = useState(false);
  const [editingSede, setEditingSede] = useState(null);
  const [sedeForm, setSedeForm] = useState({ nombre: '', tipo: 'Sucursal', areas: [], esDestino: true });
  const [selectedAreaToAdd, setSelectedAreaToAdd] = useState('');

  const [isAreaModalOpen, setIsAreaModalOpen] = useState(false);
  const [editingArea, setEditingArea] = useState(null);
  const [areaForm, setAreaForm] = useState({ nombre: '', excluirTransferencias: false });

  const [dialog, setDialog] = useState({
    isOpen: false,
    type: 'alert',
    title: '',
    message: '',
    variant: 'primary',
    confirmText: 'Aceptar',
    cancelText: 'Cancelar',
    onConfirm: () => {},
    onCancel: () => {}
  });

  const closeDialog = () => setDialog(prev => ({ ...prev, isOpen: false }));

  useEffect(() => {
    const unsubUsers = userService.subscribeUsers((list) => setUsersList(list), { realtime: true });
    const unsubSedes = organizationService.subscribeSedes((list) => setSedesList(list), { realtime: true });
    const unsubAreas = organizationService.subscribeAreas((list) => setAreasList(list), { realtime: true });

    const handleRefreshedUsers = (e) => {
      if (e.detail && Array.isArray(e.detail)) {
        setUsersList(e.detail);
      }
    };
    window.addEventListener('erp_users_refreshed', handleRefreshedUsers);

    return () => {
      if (typeof unsubUsers === 'function') unsubUsers();
      if (typeof unsubSedes === 'function') unsubSedes();
      if (typeof unsubAreas === 'function') unsubAreas();
      window.removeEventListener('erp_users_refreshed', handleRefreshedUsers);
    };
  }, []);
  
  useEffect(() => {
    localStorage.setItem('erp_admin_active_tab', activeTab);
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [activeTab]);

  const handleOpenCreateUser = () => {
    setEditingUser(null);
    setUserForm({
      username: '',
      password: '',
      confirmPassword: '',
      nombre: '',
      sede: '',
      sedeId: '',
      area: '',
      areaId: '',
      roles: ['solicitar'],
      excluirDestinatario: false
    });
    setShowPassword(false);
    setShowConfirmPassword(false);
    setFormError('');
    setIsUserModalOpen(true);
  };

  const handleOpenEditUser = (user) => {
    setEditingUser(user);
    const sedeObj = sedesList.find(s => s.nombre === user.sede || s.id === user.sedeId);
    const sedeAreas = sedeObj?.areas || [];

    const isRootAdmin = typeof user?.username === 'string' && user.username.toLowerCase() === 'administrador';
    let userRoles = Array.isArray(user?.roles)
      ? user.roles.filter(r => typeof r === 'string')
      : (typeof user?.roles === 'string' ? [user.roles] : ['solicitar']);
    if (userRoles.length === 0) userRoles = ['solicitar'];
    if (isRootAdmin) {
      if (!userRoles.includes('admin')) userRoles = [...userRoles, 'admin'];
      if (!userRoles.includes('catalogo')) userRoles = [...userRoles, 'catalogo'];
      if (!userRoles.includes('activos')) userRoles = [...userRoles, 'activos'];
      if (!userRoles.includes('inventario_fisico')) userRoles = [...userRoles, 'inventario_fisico'];
    }

    const currentAreaObj = resolveAreaObj(user.areaId || user.area, areasList);
    const rawAreaLower = String(user.area || '').trim().toLowerCase();
    const isUnassignedAreaText = !rawAreaLower || rawAreaLower === 'sin área' || rawAreaLower === 'sin area' || rawAreaLower === 'general';

    setUserForm({
      username: user.username,
      password: '',
      confirmPassword: '',
      nombre: user.nombre,
      sede: user.sede || '',
      sedeId: user.sedeId || sedeObj?.id || '',
      area: currentAreaObj?.nombre || (isUnassignedAreaText ? '' : user.area) || '',
      areaId: currentAreaObj?.id || (isUnassignedAreaText ? '' : user.areaId) || '',
      roles: userRoles,
      excluirDestinatario: Boolean(user.excluirDestinatario)
    });
    setShowPassword(false);
    setShowConfirmPassword(false);
    setFormError('');
    setIsUserModalOpen(true);
  };

  const handleSedeChange = (sedeNombre) => {
    if (!sedeNombre) {
      setUserForm(prev => ({ ...prev, sede: '', sedeId: '', area: '', areaId: '' }));
      return;
    }
    const sedeObj = sedesList.find(s => s.nombre === sedeNombre || s.id === sedeNombre);
    const sedeAreas = sedeObj?.areas || [];

    setUserForm(prev => {
      const currentArea = prev?.area || '';
      const currentAreaId = prev?.areaId || '';
      const areaObj = resolveAreaObj(currentAreaId || currentArea, areasList);
      const isExcluded = Boolean(areaObj?.excluirTransferencias);
      const isSedeArea = sedeAreas.some(sa => {
        const saObj = resolveAreaObj(sa, areasList);
        return saObj?.id === areaObj?.id || normalizeStr(saObj?.nombre) === normalizeStr(currentArea);
      });

      const isValidArea = Boolean(currentArea && (isExcluded || isSedeArea));

      return {
        ...prev,
        sede: sedeObj?.nombre || sedeNombre,
        sedeId: sedeObj?.id || '',
        area: isValidArea ? (areaObj?.nombre || currentArea) : '',
        areaId: isValidArea ? (areaObj?.id || currentAreaId) : ''
      };
    });
  };

  const toggleRole = (role) => {
    let currentRoles = [...userForm.roles];
    if (currentRoles.includes(role)) {
      if (currentRoles.length === 1) {
        setFormError('El usuario debe conservar al menos un rol asignado.');
        return;
      }
      if (editingUser?.username?.toLowerCase() === 'administrador' && (role === 'admin' || role === 'catalogo')) {
        setFormError('El Administrador principal conserva acceso a todos los módulos.');
        return;
      }
      currentRoles = currentRoles.filter(r => r !== role);
    } else {
      currentRoles.push(role);
    }
    setFormError('');
    setUserForm({ ...userForm, roles: currentRoles });
  };

  const handleSaveUser = async (e) => {
    e.preventDefault();
    setFormError('');

    const cleanUsername = (userForm.username || '').trim();
    if (!cleanUsername) {
      setFormError('El nombre de usuario es obligatorio.');
      return;
    }

    const excludeId = editingUser ? (editingUser.id || editingUser.username) : null;
    const usernameConflict = findConflictingUser(usersList, cleanUsername, excludeId);
    if (usernameConflict) {
      if (String(usernameConflict.username || '').trim().toLowerCase() === cleanUsername.toLowerCase()) {
        setFormError(`El username "@${usernameConflict.username}" ya está registrado.`);
      } else {
        setFormError(
          `El username "${cleanUsername}" entra en conflicto con "@${usernameConflict.username}" porque generan el mismo identificador interno.`
        );
      }
      return;
    }

    if (!userForm.sede) {
      setFormError('Por favor selecciona una sede para el usuario.');
      return;
    }

    const selectedSedeObj = sedesList.find(s => s.nombre === userForm.sede || s.id === userForm.sedeId);
    const sedeAreas = selectedSedeObj?.areas || [];

    const hasTransferRoles = userForm.roles.some(r => r === 'solicitar' || r === 'despachar');
    if (hasTransferRoles && sedeAreas.length > 0 && !userForm.area) {
      setFormError(`El rol operativo de transferencias en "${userForm.sede}" requiere que selecciones una sub-área.`);
      return;
    }

    const isEditMode = Boolean(editingUser);
    const hasPasswordInput = Boolean(userForm.password || userForm.confirmPassword);

    if (!isEditMode || hasPasswordInput) {
      if (userForm.password !== userForm.confirmPassword) {
        setFormError('Las contraseñas no coinciden. Por favor verifica.');
        return;
      }
      if (userForm.password.trim().length < 3) {
        setFormError('La contraseña debe tener al menos 3 caracteres.');
        return;
      }
    }

    setIsProcessing(true);
    const finalArea = (userForm.area || '').trim();
    const selectedAreaObj = resolveAreaObj(userForm.areaId || finalArea, areasList);
    const isAreaExcluded = Boolean(selectedAreaObj?.excluirTransferencias);
    const finalExcluirDestinatario = isAreaExcluded ? true : Boolean(userForm.excluirDestinatario);

    const payload = {
      username: userForm.username,
      nombre: userForm.nombre,
      sede: selectedSedeObj?.nombre || userForm.sede,
      sedeId: selectedSedeObj?.id || userForm.sedeId || '',
      area: selectedAreaObj?.nombre || finalArea,
      areaId: selectedAreaObj?.id || userForm.areaId || '',
      roles: userForm.roles,
      excluirDestinatario: finalExcluirDestinatario
    };

    if (!isEditMode || hasPasswordInput) {
      payload.password = userForm.password;
    }

    try {
      if (editingUser) {
        await userService.updateUser(editingUser.id || editingUser.username, payload);
        playSuccessSound();
        setDialog({ isOpen: true, type: 'alert', title: 'Actualizado', message: `Usuario guardado.`, variant: 'success', onConfirm: closeDialog });
      } else {
        await userService.createUser(payload);
        playSuccessSound();
        setDialog({ isOpen: true, type: 'alert', title: 'Creado', message: `Usuario registrado.`, variant: 'success', onConfirm: closeDialog });
      }
      setIsUserModalOpen(false);
      userService.refreshUsers();
    } catch (err) {
      setFormError(err.message || 'Error al guardar el usuario.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDeleteUser = (user) => {
    if (!isRootAdmin) {
      setDialog({
        isOpen: true,
        type: 'alert',
        title: 'Acción no permitida',
        message: 'Solo el Administrador principal tiene permisos para eliminar usuarios.',
        variant: 'danger',
        onConfirm: closeDialog
      });
      return;
    }
    if (user.username.toLowerCase() === 'administrador') {
      setDialog({ isOpen: true, type: 'alert', title: 'Acción no permitida', message: 'El Administrador principal no se puede eliminar.', variant: 'danger', onConfirm: closeDialog });
      return;
    }
    if (user.username.toLowerCase() === currentUser?.username?.toLowerCase()) {
      setDialog({ isOpen: true, type: 'alert', title: 'Acción no permitida', message: 'No puedes eliminar tu propia cuenta en sesión.', variant: 'danger', onConfirm: closeDialog });
      return;
    }
    setDialog({
      isOpen: true, type: 'confirm', title: 'Eliminar Usuario',
      message: `¿Eliminar permanentemente a "${user.nombre}"?`, variant: 'danger',
      onConfirm: async () => {
        closeDialog();
        setIsProcessing(true);
        try {
          await userService.deleteUser(user.id || user.username);
          playSuccessSound();
        } catch (err) {
          setDialog({ isOpen: true, type: 'alert', title: 'Error', message: err.message, variant: 'danger', onConfirm: closeDialog });
        } finally {
          setIsProcessing(false);
        }
      },
      onCancel: closeDialog
    });
  };

  const handleOpenCreateSede = () => {
    setEditingSede(null);
    setSedeForm({ nombre: '', tipo: 'Sucursal', areas: [], esDestino: true });
    setSelectedAreaToAdd('');
    setIsSedeModalOpen(true);
  };

  const handleOpenEditSede = (sede) => {
    setEditingSede(sede);
    setSedeForm({
      nombre: sede.nombre,
      tipo: sede.tipo || 'Sucursal',
      areas: Array.isArray(sede.areas) ? [...sede.areas] : [],
      esDestino: sede.esDestino !== false
    });
    setSelectedAreaToAdd('');
    setIsSedeModalOpen(true);
  };

  const handleAddAreaToSedeForm = (areaIdOrName = null) => {
    const clean = (areaIdOrName || selectedAreaToAdd || '').trim();
    if (!clean) return;
    const aObj = resolveAreaObj(clean, areasList);
    const idToAdd = aObj?.id || clean;
    const isAlready = sedeForm.areas.some(a => {
      const match = resolveAreaObj(a, areasList);
      return (match?.id && match.id === idToAdd) || a === clean || a === idToAdd;
    });
    if (isAlready) {
      setDialog({
        isOpen: true,
        type: 'alert',
        title: 'Área duplicada',
        message: `El área "${aObj?.nombre || clean}" ya está asociada a esta sede.`,
        variant: 'primary',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
      return;
    }
    setSedeForm(prev => ({ ...prev, areas: [...prev.areas, idToAdd] }));
    setSelectedAreaToAdd('');
  };

  const handleRemoveAreaFromSedeForm = (areaToRemove) => {
    setSedeForm(prev => ({
      ...prev,
      areas: prev.areas.filter(a => {
        if (a === areaToRemove) return false;
        const match = resolveAreaObj(a, areasList);
        return match?.id !== areaToRemove && match?.nombre !== areaToRemove;
      })
    }));
  };

  const handleSaveSede = async (e) => {
    e.preventDefault();
    if (!sedeForm.nombre.trim()) return;
    if (!sedeForm.tipo) {
      setDialog({
        isOpen: true,
        type: 'alert',
        title: 'Tipo Requerido',
        message: 'Por favor selecciona el tipo de sede (Sucursal o Matriz).',
        variant: 'primary',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
      return;
    }
    setIsProcessing(true);

    try {
      if (editingSede) {
        const oldName = editingSede.nombre;
        const newName = sedeForm.nombre.trim();
        await organizationService.updateSede(editingSede.id, newName, sedeForm.tipo, sedeForm.areas, sedeForm.esDestino);

        if (oldName && newName && oldName.toLowerCase() !== newName.toLowerCase()) {
          const affectedUsers = usersList.filter(u => (u.sede || '').toLowerCase() === oldName.toLowerCase());
          for (const u of affectedUsers) {
            try {
              await userService.updateUser(u.id || u.username, { sede: newName });
            } catch (_) {}
          }
        }
        playSuccessSound();
        setDialog({ isOpen: true, type: 'alert', title: 'Sede Actualizada', message: `La sede "${newName}" se actualizó correctamente.`, variant: 'success', onConfirm: closeDialog });
      } else {
        await organizationService.createSede(sedeForm.nombre, sedeForm.tipo, sedeForm.areas, sedeForm.esDestino);
        playSuccessSound();
        setDialog({ isOpen: true, type: 'alert', title: 'Sede Creada', message: `La sede "${sedeForm.nombre}" se registró correctamente.`, variant: 'success', onConfirm: closeDialog });
      }
      setIsSedeModalOpen(false);
      organizationService.refreshSedesAndAreas();
    } catch (err) {
      setDialog({ isOpen: true, type: 'alert', title: 'Error', message: err.message, variant: 'danger', onConfirm: closeDialog });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDeleteSede = (sede) => {
    if (!isRootAdmin) {
      setDialog({
        isOpen: true,
        type: 'alert',
        title: 'Acción no permitida',
        message: 'Solo el Administrador principal tiene permisos para eliminar sedes.',
        variant: 'danger',
        onConfirm: closeDialog
      });
      return;
    }
    const assignedUsers = usersList.filter(
      u => (u.sede || '').toLowerCase() === (sede.nombre || '').toLowerCase()
    );

    const warnMsg = assignedUsers.length > 0
      ? `ATENCIÓN: Hay ${assignedUsers.length} usuario(s) asignados a esta sede (${assignedUsers.map(u => u.nombre).slice(0, 3).join(', ')}${assignedUsers.length > 3 ? '...' : ''}).\n\n¿Deseas eliminar la sede "${sede.nombre}" de todos modos?`
      : `¿Deseas eliminar permanentemente la sede "${sede.nombre}"?`;

    setDialog({
      isOpen: true,
      type: 'confirm',
      title: '¿Eliminar Sede?',
      message: warnMsg,
      variant: 'danger',
      confirmText: 'Sí, eliminar',
      cancelText: 'Cancelar',
      onConfirm: async () => {
        closeDialog();
        setIsProcessing(true);
        try {
          await organizationService.deleteSede(sede.id);
          organizationService.refreshSedesAndAreas();
          playSuccessSound();
          setDialog({ isOpen: true, type: 'alert', title: 'Sede Eliminada', message: `La sede "${sede.nombre}" fue eliminada.`, variant: 'success', onConfirm: closeDialog });
        } catch (err) {
          setDialog({ isOpen: true, type: 'alert', title: 'Error', message: err.message, variant: 'danger', onConfirm: closeDialog });
        } finally {
          setIsProcessing(false);
        }
      },
      onCancel: closeDialog
    });
  };

  const handleOpenCreateArea = () => {
    setEditingArea(null);
    setAreaForm({ nombre: '', excluirTransferencias: false });
    setIsAreaModalOpen(true);
  };

  const handleOpenEditArea = (area) => {
    setEditingArea(area);
    setAreaForm({
      nombre: area.nombre,
      excluirTransferencias: Boolean(area.excluirTransferencias)
    });
    setIsAreaModalOpen(true);
  };

  const handleSaveArea = async (e) => {
    e.preventDefault();
    if (!areaForm.nombre.trim()) return;
    setIsProcessing(true);

    try {
      if (editingArea) {
        const oldName = editingArea.nombre;
        const newName = areaForm.nombre.trim();
        await organizationService.updateArea(editingArea.id, newName, areaForm.excluirTransferencias);

        if (oldName && newName && oldName.toLowerCase() !== newName.toLowerCase()) {
          for (const s of sedesList) {
            if (s.areas && s.areas.includes(oldName)) {
              const newAreas = s.areas.map(a => a === oldName ? newName : a);
              try {
                await organizationService.updateSede(s.id, s.nombre, s.tipo, newAreas);
              } catch (_) {}
            }
          }
          const affectedUsers = usersList.filter(u => (u.area || '').toLowerCase() === oldName.toLowerCase());
          for (const u of affectedUsers) {
            try {
              await userService.updateUser(u.id || u.username, { area: newName });
            } catch (_) {}
          }
        }
        playSuccessSound();
        setDialog({ isOpen: true, type: 'alert', title: 'Área Actualizada', message: `El área "${newName}" se actualizó correctamente.`, variant: 'success', onConfirm: closeDialog });
      } else {
        await organizationService.createArea(areaForm.nombre, areaForm.excluirTransferencias);
        playSuccessSound();
        setDialog({ isOpen: true, type: 'alert', title: 'Área Creada', message: `El área "${areaForm.nombre}" se registró correctamente.`, variant: 'success', onConfirm: closeDialog });
      }
      setIsAreaModalOpen(false);
      organizationService.refreshSedesAndAreas();
    } catch (err) {
      setDialog({ isOpen: true, type: 'alert', title: 'Error', message: err.message, variant: 'danger', onConfirm: closeDialog });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDeleteArea = (area) => {
    if (!isRootAdmin) {
      setDialog({
        isOpen: true,
        type: 'alert',
        title: 'Acción no permitida',
        message: 'Solo el Administrador principal tiene permisos para eliminar áreas.',
        variant: 'danger',
        onConfirm: closeDialog
      });
      return;
    }
    const assignedUsers = usersList.filter(
      u => (u.area || '').toLowerCase() === (area.nombre || '').toLowerCase()
    );

    const warnMsg = assignedUsers.length > 0
      ? `ATENCIÓN: Hay ${assignedUsers.length} usuario(s) asignados a esta área (${assignedUsers.map(u => u.nombre).slice(0, 3).join(', ')}${assignedUsers.length > 3 ? '...' : ''}).\n\n¿Deseas eliminar el área "${area.nombre}" de todos modos?`
      : `¿Deseas eliminar permanentemente el área "${area.nombre}"?`;

    setDialog({
      isOpen: true,
      type: 'confirm',
      title: '¿Eliminar Área?',
      message: warnMsg,
      variant: 'danger',
      confirmText: 'Sí, eliminar',
      cancelText: 'Cancelar',
      onConfirm: async () => {
        closeDialog();
        setIsProcessing(true);
        try {
          await organizationService.deleteArea(area.id);
          for (const s of sedesList) {
            if (s.areas && s.areas.includes(area.nombre)) {
              const newAreas = s.areas.filter(a => a !== area.nombre);
              try {
                await organizationService.updateSede(s.id, s.nombre, s.tipo, newAreas);
              } catch (_) {}
            }
          }
          organizationService.refreshSedesAndAreas();
          playSuccessSound();
          setDialog({ isOpen: true, type: 'alert', title: 'Área Eliminada', message: `El área "${area.nombre}" fue eliminada.`, variant: 'success', onConfirm: closeDialog });
        } catch (err) {
          setDialog({ isOpen: true, type: 'alert', title: 'Error', message: err.message, variant: 'danger', onConfirm: closeDialog });
        } finally {
          setIsProcessing(false);
        }
      },
      onCancel: closeDialog
    });
  };

  if (!hasAdminAccess) {
    return (
      <div className="max-w-md mx-auto text-center py-16 space-y-4 animate-fade-in select-none">
        <div className="w-16 h-16 rounded-3xl bg-red-50 text-red-600 flex items-center justify-center mx-auto shadow-sm">
          <Shield className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-slate-800">Acceso Restringido</h2>
        <p className="text-xs sm:text-sm text-slate-500">
          No cuentas con el rol de administración de Usuarios, Sedes y Áreas. Solicita este rol a un administrador para ingresar.
        </p>
        <button
          onClick={onBack}
          className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-2xl text-xs font-bold transition-all shadow-md cursor-pointer"
        >
          Volver al Inicio
        </button>
      </div>
    );
  }

  const searchQuery = typeof searchUser === 'string' ? searchUser.toLowerCase() : '';
  const filteredUsers = usersList.filter(u =>
    (typeof u?.nombre === 'string' && u.nombre.toLowerCase().includes(searchQuery)) ||
    (typeof u?.username === 'string' && u.username.toLowerCase().includes(searchQuery)) ||
    (typeof u?.sede === 'string' && u.sede.toLowerCase().includes(searchQuery))
  );

  return (
    <div className="max-w-3xl mx-auto space-y-6 pb-20 relative">
      
      {isProcessing && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/40 animate-fade-in">
          <div className="bg-white p-6 rounded-3xl shadow-2xl flex flex-col items-center gap-3">
            <Loader2 className="w-10 h-10 text-blue-600 animate-spin" />
            <span className="text-sm font-bold text-slate-800">Procesando...</span>
          </div>
        </div>,
        document.body
      )}

      <div className="sticky top-16 z-30 bg-slate-50 dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 pt-2 pb-3 -mx-4 px-4 sm:-mx-6 sm:px-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <button
            onClick={onBack}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-900 px-3.5 py-1.5 rounded-full border border-slate-200/80 dark:border-slate-800 shadow-sm transition-all active:scale-95 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Volver al Dashboard</span>
          </button>

          <div className="bg-slate-200/80 dark:bg-slate-800 p-1 rounded-full grid grid-cols-3 sm:flex text-xs font-medium border border-transparent dark:border-slate-700/60 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={() => handleSwitchTab('usuarios')}
              className={`px-2 sm:px-3 py-1.5 sm:py-1 rounded-full text-center whitespace-nowrap truncate transition-all cursor-pointer ${
                activeTab === 'usuarios'
                  ? 'bg-white text-slate-900 shadow-sm font-semibold dark:bg-slate-900 dark:text-white dark:border dark:border-slate-700'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Usuarios ({usersList.length})
            </button>
            <button
              type="button"
              onClick={() => handleSwitchTab('sedes')}
              className={`px-2 sm:px-3 py-1.5 sm:py-1 rounded-full text-center whitespace-nowrap truncate transition-all cursor-pointer ${
                activeTab === 'sedes'
                  ? 'bg-white text-slate-900 shadow-sm font-semibold dark:bg-slate-900 dark:text-white dark:border dark:border-slate-700'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Sedes ({sedesList.length})
            </button>
            <button
              type="button"
              onClick={() => handleSwitchTab('areas')}
              className={`px-2 sm:px-3 py-1.5 sm:py-1 rounded-full text-center whitespace-nowrap truncate transition-all cursor-pointer ${
                activeTab === 'areas'
                  ? 'bg-white text-slate-900 shadow-sm font-semibold dark:bg-slate-900 dark:text-white dark:border dark:border-slate-700'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Áreas ({areasList.length})
            </button>
          </div>
        </div>
      </div>

      {activeTab === 'usuarios' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-4 rounded-3xl border border-slate-200/80 shadow-sm">
            <div className="flex-1">
              <MarqueeSearchInput
                placeholder="Buscar por nombre, usuario o sede..."
                value={searchUser}
                onChange={(e) => setSearchUser(e.target.value)}
                onClear={() => setSearchUser('')}
              />
            </div>
            <button onClick={handleOpenCreateUser} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-2xl shadow-sm transition-all cursor-pointer shrink-0">
              <Plus className="w-4 h-4" />
              <span>Nuevo Usuario</span>
            </button>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
            {filteredUsers.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">No hay usuarios registrados.</div>
            ) : (
              filteredUsers.map((user) => {
                const isAdmin = user.username.toLowerCase() === 'administrador';
                const isAdministrativo = String(user.area || '').trim().toLowerCase() === 'administrativo';
                const isExcluded = Boolean(user.excluirDestinatario);

                return (
                  <div key={user.id || user.username} className="p-4 sm:p-5 flex items-center justify-between gap-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/60 transition-colors">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">{user.nombre}</h4>
                        <span className="font-mono text-[11px] text-slate-400">@{user.username}</span>
                        {isAdmin && <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">Principal</span>}
                        {(isAdministrativo || isExcluded) && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 flex items-center gap-1">
                            <UserX className="w-3 h-3" />
                            Excluido de envíos
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>{user.sede || 'Sin sede'}</span><span>&bull;</span><span>{user.area || 'Sin área'}</span>
                      </div>
                      <div className="flex items-center gap-1.5 pt-1 flex-wrap">
                        {user.roles?.includes('solicitar') && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200">Solicitar</span>}
                        {user.roles?.includes('despachar') && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">Despachar</span>}
                        {user.roles?.includes('material') && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200">Material</span>}
                        {user.roles?.includes('activos') && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-300">Activos</span>}
                        {user.roles?.includes('inventario_fisico') && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200">Inventario de Productos</span>}
                        {(user.roles?.includes('admin') || user.username?.toLowerCase() === 'administrador') && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 flex items-center gap-1">
                            <Users className="w-3 h-3" />
                            Usuarios y Sedes
                          </span>
                        )}
                        {(user.roles?.includes('catalogo') || user.username?.toLowerCase() === 'administrador') && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 flex items-center gap-1">
                            <Database className="w-3 h-3" />
                            Catálogo Base
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button onClick={() => handleOpenEditUser(user)} className="px-3 py-1.5 bg-slate-100 hover:bg-blue-50 dark:bg-slate-800 dark:hover:bg-blue-900/40 text-slate-700 hover:text-blue-700 dark:text-slate-300 dark:hover:text-blue-400 rounded-xl text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer" title="Modificar">
                        <Edit2 className="w-3.5 h-3.5" /><span className="hidden sm:inline">Modificar</span>
                      </button>
                      {isRootAdmin && !isAdmin && (
                        <button onClick={() => handleDeleteUser(user)} className="w-8 h-8 rounded-xl bg-slate-100 hover:bg-red-50 dark:bg-slate-800 dark:hover:bg-red-900/40 text-slate-400 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer" title="Eliminar">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {activeTab === 'sedes' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Sucursales y Matriz</h3>
              <p className="text-xs text-slate-400 dark:text-slate-400">Puntos de operación y distribución</p>
            </div>
            <button onClick={handleOpenCreateSede} className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-2xl shadow-sm transition-all cursor-pointer">
              <Plus className="w-4 h-4" /><span>Nueva Sede</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {sedesList.map((sede) => {
              const areas = Array.isArray(sede.areas) ? sede.areas : [];
              return (
                <div key={sede.id} className="bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 hover:border-slate-300 dark:hover:border-slate-700/80 hover:bg-slate-50/40 dark:hover:bg-slate-800/40 transition-all">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400 flex items-center justify-center shrink-0">
                        <Building2 className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white">{sede.nombre}</h4>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span className="text-[10px] text-slate-400 font-medium">{sede.tipo || 'Sucursal'}</span>
                          <span className="text-slate-300 dark:text-slate-600 text-[10px]">&bull;</span>
                          {sede.esDestino !== false ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              Destinataria
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                              <X className="w-2.5 h-2.5" />
                              No destinataria
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button onClick={() => handleOpenEditSede(sede)} className="w-8 h-8 rounded-xl text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/40 dark:hover:text-blue-400 flex items-center justify-center transition-colors cursor-pointer" title="Editar">
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      {isRootAdmin && (
                        <button onClick={() => handleDeleteSede(sede)} className="w-8 h-8 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/40 dark:hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer" title="Eliminar">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
                    {areas.length > 0 ? (
                      <>
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mr-1">Áreas ({areas.length}):</span>
                        {areas.map((ar, idx) => {
                          const aObj = resolveAreaObj(ar, areasList);
                          return (
                            <span key={idx} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-medium border border-slate-200/60 dark:border-slate-700/60">
                              <Layers className="w-2.5 h-2.5 text-blue-500 dark:text-blue-400" />
                              {aObj?.nombre || ar}
                            </span>
                          );
                        })}
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-400 italic flex items-center gap-1">
                        <Info className="w-3 h-3 text-slate-300 dark:text-slate-600" /> Sede directa (sin sub-áreas)
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'areas' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Áreas y Departamentos</h3>
              <p className="text-xs text-slate-400 dark:text-slate-400">Patente, Genérico, Piso, Naturista, etc. Gestionadas por ID automático de Firebase.</p>
            </div>
            <button onClick={handleOpenCreateArea} className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-2xl shadow-sm transition-all cursor-pointer">
              <Plus className="w-4 h-4" /><span>Nueva Área</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {areasList.map((area) => (
              <div key={area.id} className="bg-white dark:bg-slate-900 p-4 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3 hover:border-slate-300 dark:hover:border-slate-700/80 hover:bg-slate-50/40 dark:hover:bg-slate-800/40 transition-all">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 ${
                    area.excluirTransferencias ? 'bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400' : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400'
                  }`}>
                    <Layers className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">{area.nombre}</h4>
                      <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-md font-semibold border border-slate-200/60 dark:border-slate-700/60" title={`ID único de Firebase: ${area.id}`}>
                        ID: {area.id}
                      </span>
                      {area.excluirTransferencias ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                          Excluida de transferencias
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Pide y despacha
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-slate-400">
                      {area.excluirTransferencias
                        ? 'No participa en solicitudes ni despachos'
                        : 'Área operativa para medicamentos'}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button onClick={() => handleOpenEditArea(area)} className="w-8 h-8 rounded-xl text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/40 dark:hover:text-blue-400 flex items-center justify-center transition-colors cursor-pointer" title="Editar">
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  {isRootAdmin && (
                    <button onClick={() => handleDeleteArea(area)} className="w-8 h-8 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/40 dark:hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer" title="Eliminar">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <AdminUserModal
        isOpen={isUserModalOpen}
        onClose={() => setIsUserModalOpen(false)}
        editingUser={editingUser}
        usersList={usersList}
        isProcessing={isProcessing}
        formError={formError}
        handleSaveUser={handleSaveUser}
        userForm={userForm}
        setUserForm={setUserForm}
        showPassword={showPassword}
        setShowPassword={setShowPassword}
        showConfirmPassword={showConfirmPassword}
        setShowConfirmPassword={setShowConfirmPassword}
        sedesList={sedesList}
        areasList={areasList}
        handleSedeChange={handleSedeChange}
        toggleRole={toggleRole}
      />

      <AdminSedeModal
        isOpen={isSedeModalOpen}
        onClose={() => setIsSedeModalOpen(false)}
        editingSede={editingSede}
        sedeForm={sedeForm}
        setSedeForm={setSedeForm}
        handleSaveSede={handleSaveSede}
        areasList={areasList}
        selectedAreaToAdd={selectedAreaToAdd}
        setSelectedAreaToAdd={setSelectedAreaToAdd}
        handleAddAreaToSedeForm={handleAddAreaToSedeForm}
        handleRemoveAreaFromSedeForm={handleRemoveAreaFromSedeForm}
      />

      <AdminAreaModal
        isOpen={isAreaModalOpen}
        onClose={() => setIsAreaModalOpen(false)}
        editingArea={editingArea}
        areaForm={areaForm}
        setAreaForm={setAreaForm}
        handleSaveArea={handleSaveArea}
      />

      <ModalDialog
        isOpen={dialog.isOpen} type={dialog.type} title={dialog.title} message={dialog.message}
        variant={dialog.variant} confirmText={dialog.confirmText} cancelText={dialog.cancelText}
        onConfirm={dialog.onConfirm} onCancel={dialog.onCancel}
      />
    </div>
  );
}

function AdminUserModal({
  isOpen,
  onClose,
  editingUser,
  usersList = [],
  isProcessing = false,
  formError,
  handleSaveUser,
  userForm,
  setUserForm,
  showPassword,
  setShowPassword,
  showConfirmPassword,
  setShowConfirmPassword,
  sedesList,
  areasList,
  handleSedeChange,
  toggleRole
}) {
  const { shouldRender, cardRef, handleClose, handleBackdropClick, backdropClass, cardClass, cardStyle } = useModalAnimation({
    isOpen,
    onClose
  });

  if (!shouldRender) return null;

  const isEditMode = Boolean(editingUser);
  const isRootAdminEdit = Boolean(
    editingUser && typeof editingUser.username === 'string' && editingUser.username.toLowerCase() === 'administrador'
  );
  const trimmedUsername = (userForm.username || '').trim();
  const excludeId = editingUser ? (editingUser.id || editingUser.username) : null;
  const conflictingUser = !isRootAdminEdit && trimmedUsername
    ? findConflictingUser(usersList, trimmedUsername, excludeId)
    : null;

  const usernameError = conflictingUser
    ? String(conflictingUser.username || '').trim().toLowerCase() === trimmedUsername.toLowerCase()
      ? `El username "@${conflictingUser.username}" ya está en uso.`
      : `Equivale al username "@${conflictingUser.username}", que ya está en uso (espacios y "_" comparten identificador).`
    : '';

  const showUsernameAvailable = Boolean(
    trimmedUsername &&
    !usernameError &&
    !isRootAdminEdit &&
    (!isEditMode || trimmedUsername.toLowerCase() !== String(editingUser?.username || '').trim().toLowerCase())
  );

  const selectedSedeObj = (sedesList || []).find(s => s && (s.nombre === userForm.sede || s.id === userForm.sedeId));
  const sedeSpecificAreas = Array.isArray(selectedSedeObj?.areas) ? selectedSedeObj.areas : [];

  const operativeSedeAreas = sedeSpecificAreas
    .filter(Boolean)
    .map(sa => resolveAreaObj(sa, areasList))
    .filter(aObj => aObj && typeof aObj.nombre === 'string' && aObj.nombre.trim() !== '' && !aObj.excluirTransferencias);

  const excludedAdminAreas = (areasList || []).filter(
    a => a && typeof a.nombre === 'string' && a.nombre.trim() !== '' && a.excluirTransferencias
  );

  const selectedAreaObj = resolveAreaObj(userForm.areaId || userForm.area, areasList);
  const isSelectedAreaExcluded = Boolean(selectedAreaObj?.excluirTransferencias);

  const content = (
    <div
      onClick={handleBackdropClick}
      className={`fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 select-none overflow-hidden overscroll-contain ${backdropClass}`}
    >
      <div
        ref={cardRef}
        style={cardStyle}
        className={`bg-white rounded-3xl w-full max-w-lg shadow-2xl border border-slate-100 max-h-[calc(100dvh-1.5rem)] sm:max-h-[90dvh] flex flex-col overflow-hidden my-auto overscroll-contain ${cardClass}`}
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0 bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-900">
              {editingUser ? `Modificar a @${editingUser.username}` : 'Registrar Nuevo Usuario'}
            </h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSaveUser} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-3.5 overscroll-contain text-xs">
            {formError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-600 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}
          <FloatingInput
            label="Nombre Completo"
            required
            placeholder="Ej. Juan Pérez"
            value={userForm.nombre}
            onChange={(e) => setUserForm({ ...userForm, nombre: e.target.value })}
          />

          <div>
            <FloatingInput
              label="Username"
              required
              disabled={isRootAdminEdit}
              placeholder="Ej. juan.patente"
              value={userForm.username}
              error={usernameError}
              onChange={(e) => setUserForm({ ...userForm, username: e.target.value })}
            />
            {isRootAdminEdit ? (
              <span className="text-[10px] text-slate-400 mt-1 block">
                El nombre de usuario del Administrador principal no puede modificarse.
              </span>
            ) : showUsernameAvailable ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 mt-1 font-medium">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>Username disponible</span>
              </span>
            ) : null}
          </div>
          
          <FloatingInput
            label={isEditMode ? 'Nueva Contraseña (opcional)' : 'Contraseña'}
            required={!isEditMode}
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder={isEditMode ? 'Dejar vacío para mantener la actual' : 'Mínimo 3 caracteres'}
            value={userForm.password}
            onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
            icon={Key}
            className="font-mono"
            endAdornment={
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            }
          />

          <FloatingInput
            label={isEditMode ? 'Confirmar Nueva Contraseña (opcional)' : 'Confirmar Contraseña'}
            required={!isEditMode}
            type={showConfirmPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder={isEditMode ? 'Repite solo si deseas cambiarla' : 'Repite la contraseña'}
            value={userForm.confirmPassword}
            onChange={(e) => setUserForm({ ...userForm, confirmPassword: e.target.value })}
            icon={Key}
            className="font-mono"
            endAdornment={
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            }
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-600 font-semibold mb-1 uppercase tracking-wider text-[11px]">Sede *</label>
              <select
                value={userForm.sede}
                onChange={(e) => handleSedeChange(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3 py-2.5 text-slate-900 focus:outline-none focus:border-blue-500"
              >
                <option value="">-- Seleccionar Sede --</option>
                {sedesList.map((s) => (
                  <option key={s.id} value={s.nombre}>
                    {s.nombre} ({s.tipo || 'Sucursal'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                  Área
                </label>
                {isSelectedAreaExcluded ? (
                  <span className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                    <Shield className="w-2.5 h-2.5" />
                    Excluida de transferencias
                  </span>
                ) : userForm.area ? (
                  <span className="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">
                    Operativa
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-400 font-bold bg-slate-100 px-2 py-0.5 rounded-full">
                    Sin área
                  </span>
                )}
              </div>

              <select
                value={userForm.area}
                disabled={!userForm.sede}
                onChange={(e) => {
                  const val = e.target.value;
                  const areaObj = resolveAreaObj(val, areasList);
                  const isAreaExcluded = Boolean(areaObj?.excluirTransferencias);
                  setUserForm(prev => ({
                    ...prev,
                    area: areaObj?.nombre || val,
                    areaId: areaObj?.id || '',
                    excluirDestinatario: isAreaExcluded ? true : prev.excluirDestinatario
                  }));
                }}
                className={`w-full bg-slate-50 border border-slate-200 rounded-2xl px-3 py-2.5 text-slate-900 focus:outline-none focus:border-blue-500 font-medium ${
                  !userForm.sede ? 'opacity-60 cursor-not-allowed' : ''
                }`}
              >
                {!userForm.sede ? (
                  <option value="">-- Primero selecciona una sede --</option>
                ) : (
                  <>
                    <option value="">-- Sin sub-área / General de la sede --</option>

                    {operativeSedeAreas.length > 0 && (
                      <optgroup label={`Áreas operativas de ${userForm.sede}`}>
                        {operativeSedeAreas.map((aObj) => (
                          <option key={`op-${aObj.id || aObj.nombre}`} value={aObj.nombre}>
                            {aObj.nombre}
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {excludedAdminAreas.length > 0 && (
                      <optgroup label="Áreas administrativas (Excluidas de transferencias)">
                        {excludedAdminAreas.map((a) => (
                          <option key={`adm-${a.id || a.nombre}`} value={a.nombre}>
                            {a.nombre} (Administrativa)
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {typeof userForm.area === 'string' && userForm.area &&
                      !operativeSedeAreas.some(a => {
                        const areaName = typeof a === 'string' ? a : a?.nombre;
                        return typeof areaName === 'string' && areaName.toLowerCase() === userForm.area.toLowerCase();
                      }) &&
                      !excludedAdminAreas.some(a => {
                        const areaName = typeof a === 'string' ? a : a?.nombre;
                        return typeof areaName === 'string' && areaName.toLowerCase() === userForm.area.toLowerCase();
                      }) && (
                        <option value={userForm.area}>
                          {userForm.area} (Asignada actualmente)
                        </option>
                    )}
                  </>
                )}
              </select>

              {isSelectedAreaExcluded ? (
                <p className="text-[10px] text-amber-700 bg-amber-50/80 border border-amber-200/60 rounded-xl px-2.5 py-1.5 mt-1.5 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>Área administrativa: No participará en solicitudes ni despachos de medicamentos, pero podrá gestionar usuarios o material según sus roles.</span>
                </p>
              ) : (
                <p className="text-[10px] text-slate-400 mt-1">
                  {!userForm.sede
                    ? 'Primero selecciona una sede para habilitar la selección de área.'
                    : operativeSedeAreas.length === 0
                    ? `La sede "${userForm.sede}" no tiene áreas operativas vinculadas. Puedes asignarle un área administrativa o dejarlo sin sub-área.`
                    : `Áreas operativas de ${userForm.sede} y áreas administrativas disponibles.`}
                </p>
              )}
            </div>
          </div>

          <div>
            <label className="block text-slate-600 font-semibold mb-1.5 uppercase tracking-wider text-[11px]">Roles Permitidos *</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div onClick={() => toggleRole('solicitar')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('solicitar') ? 'bg-blue-50/70 border-blue-400 text-blue-900 shadow-sm dark:bg-blue-950/40 dark:border-blue-500/50 dark:text-blue-200' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Solicitar Pedido</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Generar y recibir pedidos</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('solicitar') ? 'bg-blue-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('solicitar') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>

              <div onClick={() => toggleRole('despachar')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('despachar') ? 'bg-emerald-50/70 border-emerald-400 text-emerald-900 shadow-sm dark:bg-emerald-950/40 dark:border-emerald-500/50 dark:text-emerald-200' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Despachar Pedido</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Surtir transferencias</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('despachar') ? 'bg-emerald-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('despachar') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>

              <div onClick={() => toggleRole('material')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('material') ? 'bg-amber-50/70 border-amber-400 text-amber-900 shadow-sm dark:bg-amber-950/40 dark:border-amber-500/50 dark:text-amber-200' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Material Brindado</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Control de insumos y alertas</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('material') ? 'bg-amber-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('material') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>

              <div onClick={() => toggleRole('admin')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('admin') ? 'bg-purple-50/70 border-purple-400 text-purple-900 shadow-sm dark:bg-purple-950/40 dark:border-purple-500/50 dark:text-purple-200' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Usuarios, Sedes y Áreas</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Gestión de cuentas y organización</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('admin') ? 'bg-purple-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('admin') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>

              <div onClick={() => toggleRole('catalogo')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('catalogo') ? 'bg-sky-50/70 border-sky-400 text-sky-900 shadow-sm dark:bg-sky-950/40 dark:border-sky-500/50 dark:text-sky-200' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Sincronizar Catálogo Central</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Sincronización y consulta del catálogo base de medicamentos</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('catalogo') ? 'bg-sky-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('catalogo') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>

              <div onClick={() => toggleRole('activos')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('activos') ? 'bg-slate-100 border-slate-400 text-slate-900 shadow-sm dark:bg-slate-800 dark:border-slate-500 dark:text-slate-100' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Inventario de Activos</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Bienes muebles, etiquetas y bajas</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('activos') ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('activos') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>

              <div onClick={() => toggleRole('inventario_fisico')} className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-all ${userForm.roles.includes('inventario_fisico') ? 'bg-rose-50/70 border-rose-400 text-rose-900 shadow-sm dark:bg-rose-950/40 dark:border-rose-500/50 dark:text-rose-200' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800/60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700/60'}`}>
                <div>
                  <span className="font-semibold text-xs block">Inventario de Productos</span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Crear o unirse a conteos de productos en sucursal</span>
                </div>
                <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ml-2 ${userForm.roles.includes('inventario_fisico') ? 'bg-rose-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}>
                  {userForm.roles.includes('inventario_fisico') && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
              </div>
            </div>
          </div>

          <div 
            onClick={() => setUserForm({ ...userForm, excluirDestinatario: !userForm.excluirDestinatario })}
            className="flex items-start gap-3 p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-2xl cursor-pointer select-none hover:bg-slate-100/80 dark:hover:bg-slate-700/50 transition-colors"
          >
            <input
              type="checkbox"
              checked={userForm.excluirDestinatario}
              onChange={(e) => setUserForm({ ...userForm, excluirDestinatario: e.target.checked })}
              className="w-4 h-4 mt-0.5 text-blue-600 rounded border-slate-300 dark:border-slate-600 focus:ring-blue-500 cursor-pointer"
            />
            <div>
              <span className="block text-xs font-bold text-slate-800 dark:text-slate-200">Excluir como destinatario</span>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-tight mt-0.5">
                No aparecerá en la lista de opciones para recibir solicitudes de transferencias.
              </span>
            </div>
          </div>

          </div>

          <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleClose}
              className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-semibold rounded-2xl cursor-pointer transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={Boolean(usernameError) || isProcessing}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-2xl shadow-sm transition-all cursor-pointer"
            >
              {editingUser ? 'Guardar Cambios' : 'Registrar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

function AdminSedeModal({
  isOpen,
  onClose,
  editingSede,
  sedeForm,
  setSedeForm,
  handleSaveSede,
  areasList,
  selectedAreaToAdd,
  setSelectedAreaToAdd,
  handleAddAreaToSedeForm,
  handleRemoveAreaFromSedeForm
}) {
  const { shouldRender, cardRef, handleClose, handleBackdropClick, backdropClass, cardClass, cardStyle } = useModalAnimation({
    isOpen,
    onClose
  });

  if (!shouldRender) return null;

  const content = (
    <div
      onClick={handleBackdropClick}
      className={`fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 select-none overflow-hidden overscroll-contain ${backdropClass}`}
    >
      <div
        ref={cardRef}
        style={cardStyle}
        className={`bg-white rounded-3xl w-full max-w-md shadow-2xl border border-slate-100 max-h-[calc(100dvh-1.5rem)] sm:max-h-[90dvh] flex flex-col overflow-hidden my-auto overscroll-contain ${cardClass}`}
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0 bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-900">{editingSede ? 'Modificar Sede' : 'Agregar Sede'}</h3>
          </div>
          <button type="button" onClick={handleClose} className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white flex items-center justify-center cursor-pointer transition-colors"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={handleSaveSede} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-3.5 overscroll-contain text-xs">
          <FloatingInput
            label="Nombre de la Sede"
            required
            placeholder="Ej. Sucursal San Jorge o Matriz Centro"
            value={sedeForm.nombre}
            onChange={(e) => setSedeForm({ ...sedeForm, nombre: e.target.value })}
          />
          <div>
            <label className="block text-slate-600 font-semibold mb-1 uppercase tracking-wider text-[11px]">Tipo *</label>
            <select value={sedeForm.tipo} onChange={(e) => setSedeForm({ ...sedeForm, tipo: e.target.value })} className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-slate-900 dark:text-white focus:outline-none focus:border-blue-500">
              <option value="">-- Seleccionar Tipo --</option>
              <option value="Sucursal">Sucursal</option>
              <option value="Matriz">Matriz / Bodega Central</option>
            </select>
          </div>

          <div>
            <label className="flex items-start gap-2.5 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 hover:bg-slate-100/70 dark:hover:bg-slate-700/50 cursor-pointer transition-colors select-none">
              <input
                type="checkbox"
                checked={sedeForm.esDestino !== false}
                onChange={(e) => setSedeForm({ ...sedeForm, esDestino: e.target.checked })}
                className="w-4 h-4 mt-0.5 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <div className="text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200 block">Sede destinataria de pedidos</span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block leading-tight mt-0.5">
                  Permite que esta sede aparezca en el selector de destino al realizar pedidos o transferencias. Desmárcalo si la sucursal es muy pequeña o no tiene capacidad para recibir pedidos.
                </span>
              </div>
            </label>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                Sub-Áreas Asociadas a la Sede
              </label>
              <span className="text-[10px] text-slate-400 font-medium">
                {sedeForm.areas.length} {sedeForm.areas.length === 1 ? 'área asignada' : 'áreas asignadas'}
              </span>
            </div>

            {areasList.length === 0 ? (
              <div className="p-3 bg-amber-50 border border-amber-200/70 rounded-2xl text-[11px] text-amber-800 space-y-1">
                <p className="font-bold flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  No hay áreas registradas en el catálogo.
                </p>
                <p className="text-[10px] text-amber-700 leading-tight">
                  Para asociar sub-áreas a esta sede, primero debes crearlas en la pestaña <strong>Áreas</strong>.
                </p>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 mb-2">
                <select
                  value={selectedAreaToAdd}
                  onChange={(e) => setSelectedAreaToAdd(e.target.value)}
                  className="w-full sm:flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-xs text-slate-900 focus:outline-none focus:border-blue-500 font-medium truncate"
                >
                  <option value="">-- Seleccionar área a asociar --</option>
                  {areasList
                    .filter(a => !sedeForm.areas.some(sa => sa === a.id || sa === a.nombre || normalizeStr(sa) === normalizeStr(a.nombre)))
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.nombre} {a.excluirTransferencias ? '(Excluida de transferencias)' : ''}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedAreaToAdd}
                  onClick={() => handleAddAreaToSedeForm()}
                  className="w-full sm:w-auto px-4 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-2xl font-semibold text-xs transition-all cursor-pointer shrink-0 shadow-sm flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Asociar</span>
                </button>
              </div>
            )}

            <div className="bg-slate-50 p-2.5 rounded-2xl border border-slate-200/80 min-h-[50px] flex flex-wrap items-center gap-1.5">
              {sedeForm.areas.length === 0 ? (
                <span className="text-[11px] text-slate-400 italic px-1">
                  Sin sub-áreas asociadas. Esta sede operará como punto directo (no requerirá seleccionar área al pedir o despachar).
                </span>
              ) : (
                sedeForm.areas.map((ar, idx) => {
                  const areaObj = resolveAreaObj(ar, areasList);
                  const isExcluded = Boolean(areaObj?.excluirTransferencias);
                  return (
                    <span
                      key={idx}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border shadow-2xs ${
                        isExcluded
                          ? 'bg-amber-50/80 text-amber-900 border-amber-200'
                          : 'bg-white text-slate-800 border-slate-200'
                      }`}
                    >
                      <Layers className={`w-3 h-3 ${isExcluded ? 'text-amber-500' : 'text-blue-500'}`} />
                      <span>{areaObj?.nombre || ar}</span>
                      <span className="font-mono text-[9px] text-slate-400 bg-slate-100 px-1 py-0.2 rounded">ID: {areaObj?.id || ar}</span>
                      {isExcluded && (
                        <span className="text-[9px] font-bold text-amber-700 bg-amber-100/70 px-1.5 py-0.2 rounded">
                          No transferible
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveAreaFromSedeForm(ar)}
                        className="w-4 h-4 rounded-full hover:bg-red-50 hover:text-red-600 text-slate-400 flex items-center justify-center transition-colors cursor-pointer"
                        title="Quitar área de esta sede"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  );
                })
              )}
            </div>
            <p className="text-[10px] text-slate-400 mt-1 leading-tight">
              Las áreas asociadas provienen del catálogo de Áreas. Si una sede tiene sub-áreas, se requerirá seleccionarla al solicitar o despachar.
            </p>
          </div>
          </div>

          <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex items-center justify-end gap-2.5 shrink-0">
            <button type="button" onClick={handleClose} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-semibold rounded-2xl cursor-pointer transition-colors">Cancelar</button>
            <button type="submit" className="px-5 py-2 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-2xl cursor-pointer shadow-sm">
              {editingSede ? 'Actualizar Sede' : 'Guardar Sede'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

function AdminAreaModal({
  isOpen,
  onClose,
  editingArea,
  areaForm,
  setAreaForm,
  handleSaveArea
}) {
  const { shouldRender, cardRef, handleClose, handleBackdropClick, backdropClass, cardClass, cardStyle } = useModalAnimation({
    isOpen,
    onClose
  });

  if (!shouldRender) return null;

  const content = (
    <div
      onClick={handleBackdropClick}
      className={`fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 select-none overflow-hidden overscroll-contain ${backdropClass}`}
    >
      <div
        ref={cardRef}
        style={cardStyle}
        className={`bg-white rounded-3xl w-full max-w-sm shadow-2xl border border-slate-100 max-h-[calc(100dvh-1.5rem)] sm:max-h-[90dvh] flex flex-col overflow-hidden my-auto overscroll-contain ${cardClass}`}
      >
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0 bg-slate-50/70 dark:bg-slate-900/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">{editingArea ? 'Modificar Área' : 'Agregar Área'}</h3>
          </div>
          <button type="button" onClick={handleClose} className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white flex items-center justify-center cursor-pointer transition-colors"><X className="w-4 h-4" /></button>
        </div>
        <form onSubmit={handleSaveArea} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-3.5 overscroll-contain text-xs">
            {editingArea?.id ? (
              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-2xl flex items-center justify-between">
                <div>
                  <span className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider">ID de Firebase</span>
                  <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-200 select-all">{editingArea.id}</span>
                </div>
                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 bg-slate-200/70 dark:bg-slate-700 px-2 py-0.5 rounded-full">
                  Autogenerado
                </span>
              </div>
            ) : (
              <div className="p-3 bg-blue-50/70 dark:bg-blue-950/40 border border-blue-100 dark:border-blue-900/40 rounded-2xl flex items-center gap-2 text-blue-700 dark:text-blue-300">
                <Info className="w-4 h-4 shrink-0 text-blue-500 dark:text-blue-400" />
                <span className="text-[11px] leading-tight">
                  Se generará un ID único de Firebase automáticamente para esta nueva área.
                </span>
              </div>
            )}

            <FloatingInput
              label="Nombre del Área"
              required
              placeholder="Ej. Farmacia, Almacén Patente o Dirección General"
              value={areaForm.nombre}
              onChange={(e) => setAreaForm({ ...areaForm, nombre: e.target.value })}
            />

            <div 
              onClick={() => setAreaForm({ ...areaForm, excluirTransferencias: !areaForm.excluirTransferencias })}
              className="flex items-start gap-3 p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-2xl cursor-pointer select-none hover:bg-slate-100/80 dark:hover:bg-slate-700/50 transition-colors"
            >
              <input
                type="checkbox"
                checked={areaForm.excluirTransferencias}
                onChange={(e) => setAreaForm({ ...areaForm, excluirTransferencias: e.target.checked })}
                className="w-4 h-4 mt-0.5 text-blue-600 rounded border-slate-300 dark:border-slate-600 focus:ring-blue-500 cursor-pointer"
              />
              <div>
                <span className="block text-xs font-bold text-slate-800 dark:text-slate-200">
                  Excluir de transferencias y pedidos
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-tight mt-0.5">
                  Esta área no participará para pedir ni despachar productos (ej. Administrativo, Contabilidad, Dirección). No aparecerá como destino de transferencias ni cajas.
                </span>
              </div>
            </div>
          </div>

          <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex items-center justify-end gap-2.5 shrink-0">
            <button type="button" onClick={handleClose} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-semibold rounded-2xl cursor-pointer transition-colors">Cancelar</button>
            <button type="submit" className="px-5 py-2 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-2xl cursor-pointer shadow-sm">
              {editingArea ? 'Actualizar' : 'Guardar Área'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
