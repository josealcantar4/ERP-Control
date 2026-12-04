/**
 * Cloud Function que escucha cambios en `solicitudes/{solicitudId}` y envía
 * notificaciones Push (FCM) en segundo plano a los dispositivos registrados en `fcm_tokens`.
 */

const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

initializeApp();

const db = getFirestore();
const messaging = getMessaging();

function normalizeStr(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function isNoAreaValue(areaStr) {
  const norm = normalizeStr(areaStr);
  return !norm || norm === 'sin area' || norm === 'sin sub-area' || norm === 'sin subarea' || norm === 'ninguna' || norm === 'n/a';
}

function isAreaExcludedFromTransfers(areaName) {
  return normalizeStr(areaName) === 'administrativo';
}

function getTransferParticipants(transfer) {
  if (!transfer) {
    return {
      recipientSede: '',
      recipientSedeId: '',
      recipientArea: '',
      recipientAreaId: '',
      recipientUser: '',
      dispatchSede: '',
      dispatchSedeId: '',
      dispatchArea: '',
      dispatchAreaId: '',
      dispatchUser: '',
      isDirect: false
    };
  }

  const isDirect = Boolean(transfer.esDespachoDirecto || transfer.sinSolicitud);

  if (isDirect) {
    const recipientSede = String(transfer.sucursalReceptora || transfer.sucursalDestino || '').trim();
    const recipientSedeId = String(transfer.sucursalReceptoraId || transfer.sucursalDestinoId || '').trim();
    const recipientArea = String(
      transfer.areaReceptora !== undefined && transfer.areaReceptora !== null && transfer.areaReceptora !== ''
        ? transfer.areaReceptora
        : (transfer.areaDestino || '')
    ).trim();
    const recipientAreaId = String(transfer.areaReceptoraId || transfer.areaDestinoId || '').trim();
    const recipientUser = String(transfer.usuarioDestino || '').trim();

    const dispatchSede = String(transfer.sucursalDespachadora || transfer.sucursalOrigen || '').trim();
    const dispatchSedeId = String(transfer.sucursalDespachadoraId || transfer.sucursalOrigenId || '').trim();
    const dispatchArea = String(
      transfer.areaDespachadora !== undefined && transfer.areaDespachadora !== null && transfer.areaDespachadora !== ''
        ? transfer.areaDespachadora
        : (transfer.areaOrigen || '')
    ).trim();
    const dispatchAreaId = String(transfer.areaDespachadoraId || transfer.areaOrigenId || '').trim();
    const dispatchUser = String(transfer.usuarioDespacho || transfer.usuarioAtencion || '').trim();

    return {
      recipientSede,
      recipientSedeId,
      recipientArea,
      recipientAreaId,
      recipientUser,
      dispatchSede,
      dispatchSedeId,
      dispatchArea,
      dispatchAreaId,
      dispatchUser,
      isDirect: true
    };
  }

  return {
    recipientSede: String(transfer.sucursalOrigen || '').trim(),
    recipientSedeId: String(transfer.sucursalOrigenId || '').trim(),
    recipientArea: String(transfer.areaOrigen || '').trim(),
    recipientAreaId: String(transfer.areaOrigenId || '').trim(),
    recipientUser: String(transfer.usuarioSolicitante || '').trim(),
    dispatchSede: String(transfer.sucursalDestino || '').trim(),
    dispatchSedeId: String(transfer.sucursalDestinoId || '').trim(),
    dispatchArea: String(transfer.areaDestino || '').trim(),
    dispatchAreaId: String(transfer.areaDestinoId || '').trim(),
    dispatchUser: String(transfer.usuarioDestino || transfer.usuarioDespacho || '').trim(),
    isDirect: false
  };
}

function canUserDispatch(transfer, currentUser) {
  if (!currentUser || !transfer) return false;
  const username = String(currentUser.username || '').toLowerCase().trim();
  const isRootAdmin = username === 'administrador';

  if (currentUser.area && isAreaExcludedFromTransfers(currentUser.area)) {
    return false;
  }

  const uRoles = Array.isArray(currentUser.roles) ? currentUser.roles : [];
  if (!uRoles.includes('despachar') && !isRootAdmin) return false;

  const userSede = normalizeStr(currentUser.sede);
  const userSedeId = String(currentUser.sedeId || '').trim();
  const userArea = normalizeStr(currentUser.area);
  const userAreaId = String(currentUser.areaId || '').trim();
  const isPatente = userArea.includes('patente');
  const isGenerico = userArea.includes('generic');

  const { dispatchSede, dispatchSedeId, dispatchArea, dispatchAreaId, dispatchUser } = getTransferParticipants(transfer);

  if (dispatchUser && dispatchUser.toLowerCase() === username) {
    return true;
  }

  if (transfer.usuarioDestino && String(transfer.usuarioDestino).toLowerCase() === username) {
    return true;
  }

  const dSede = normalizeStr(dispatchSede);
  const dArea = normalizeStr(dispatchArea);

  const matchesSede = !dSede
    ? (userSede.includes('matriz') || userSede === '' || isRootAdmin)
    : (dSede === userSede || (userSedeId && dispatchSedeId && userSedeId === dispatchSedeId));

  if (!matchesSede) {
    if (isRootAdmin && !userSede) return true;
    return false;
  }

  if (isNoAreaValue(dArea) && isNoAreaValue(userArea)) {
    return true;
  }

  if (dispatchAreaId && userAreaId && dispatchAreaId === userAreaId) {
    return true;
  }

  if (dArea && userArea && !isNoAreaValue(dArea) && !isNoAreaValue(userArea)) {
    if (isPatente) return dArea.includes('patente');
    if (isGenerico) return dArea.includes('generic');
    return dArea === userArea || dArea.includes(userArea) || userArea.includes(dArea);
  }

  return !dArea || isNoAreaValue(dArea) || !userArea;
}

function canUserReceive(transfer, currentUser) {
  if (!currentUser || !transfer) return false;
  if (transfer.estado !== 'completada' && transfer.estado !== 'faltantes_despachados') {
    return false;
  }

  if (currentUser.excluirDestinatario) {
    return false;
  }

  if (currentUser.area && isAreaExcludedFromTransfers(currentUser.area)) {
    return false;
  }

  const username = String(currentUser.username || '').toLowerCase().trim();
  const isRootAdmin = username === 'administrador';
  const uRoles = Array.isArray(currentUser.roles) ? currentUser.roles : [];

  const hasReceiveRole = uRoles.includes('solicitar') || uRoles.includes('recibir');
  if (!hasReceiveRole && !isRootAdmin) {
    return false;
  }

  const userSede = normalizeStr(currentUser.sede);
  const userSedeId = String(currentUser.sedeId || '').trim();
  const userArea = normalizeStr(currentUser.area);
  const userAreaId = String(currentUser.areaId || '').trim();

  const {
    recipientSede,
    recipientSedeId,
    recipientArea,
    recipientAreaId,
    recipientUser,
    dispatchSede,
    dispatchArea,
    isDirect
  } = getTransferParticipants(transfer);

  const rSede = normalizeStr(recipientSede);
  const rArea = normalizeStr(recipientArea);

  if (recipientUser && recipientUser.toLowerCase() === username) {
    return true;
  }

  const isSedeMatch =
    (userSede && rSede === userSede) ||
    (userSedeId && recipientSedeId && userSedeId === recipientSedeId) ||
    (isDirect && userSede && (
      normalizeStr(transfer.sucursalDestino) === userSede ||
      normalizeStr(transfer.sucursalReceptora) === userSede
    ));

  if (!isSedeMatch) {
    if (isRootAdmin && !userSede) return true;
    return false;
  }

  const isErroneousSenderAreaFallback = Boolean(
    isDirect &&
    dispatchArea &&
    (
      rArea === normalizeStr(dispatchArea) ||
      rArea.includes(normalizeStr(dispatchArea)) ||
      normalizeStr(dispatchArea).includes(rArea)
    ) &&
    rSede !== normalizeStr(dispatchSede)
  );

  if (isNoAreaValue(rArea) && isNoAreaValue(userArea)) {
    return true;
  }

  if (
    !rArea ||
    !recipientArea ||
    rArea === 'sin area' ||
    rArea === 'sin sub-area' ||
    rArea === 'sin subarea' ||
    isErroneousSenderAreaFallback
  ) {
    return true;
  }

  if (recipientAreaId && userAreaId && recipientAreaId === userAreaId) {
    return true;
  }

  if (rArea && userArea && !isNoAreaValue(rArea) && !isNoAreaValue(userArea)) {
    if (rArea === userArea || rArea.includes(userArea) || userArea.includes(rArea)) {
      return true;
    }
  }

  if (!userArea) {
    return true;
  }

  if (isDirect && rSede && userSede === rSede && normalizeStr(dispatchSede) !== rSede) {
    return true;
  }

  return false;
}

exports.onSolicitudWriteSendPush = onDocumentWritten('solicitudes/{solicitudId}', async (event) => {
  const afterSnap = event.data?.after;
  if (!afterSnap || !afterSnap.exists) return;

  const afterData = afterSnap.data();
  const beforeData = event.data?.before?.exists ? event.data.before.data() : null;
  const solicitudId = event.params.solicitudId;

  if (!afterData || !afterData.estado || afterData.estado === 'borrador') {
    return;
  }

  const prevEstado = beforeData?.estado || '';
  const nextEstado = afterData.estado;
  const sameState = prevEstado === nextEstado;
  const reReported = nextEstado === 'recibida_incompleta' &&
    beforeData?.fechaReporteFaltantes !== afterData?.fechaReporteFaltantes;

  if (sameState && !reReported) {
    return;
  }

  const folioTxt = afterData.folio || 'Sin Folio';
  const solUser = String(afterData.usuarioSolicitante || '').toLowerCase().trim();
  const dispUser = String(afterData.usuarioDespacho || '').toLowerCase().trim();
  const { recipientSede, recipientArea, dispatchSede, dispatchArea, isDirect } = getTransferParticipants(afterData);

  let title = '';
  let body = '';
  let targetScreen = '';
  let matchFn = null;

  if ((nextEstado === 'enviada' || nextEstado === 'en_despacho') && (!beforeData || prevEstado === 'borrador')) {
    const fromTxt = recipientArea ? `${recipientSede} (${recipientArea})` : (recipientSede || 'Sucursal');
    const destTxt = dispatchArea ? ` para ${dispatchArea}` : '';
    title = 'Nueva Solicitud Recibida';
    body = `${fromTxt} ha solicitado el pedido ${folioTxt}${destTxt}.`;
    targetScreen = 'despachar';
    matchFn = (tokenUser) => {
      const uName = String(tokenUser.username || '').toLowerCase().trim();
      return canUserDispatch(afterData, tokenUser) && uName !== solUser;
    };
  } else if (nextEstado === 'completada') {
    const originSender = dispatchSede
      ? `${dispatchSede}${dispatchArea ? ` (${dispatchArea})` : ''}`
      : (dispatchArea || 'Bodega');
    title = 'Pedido Despachado en Camino';
    body = isDirect
      ? `${originSender} envió un pedido directo (${folioTxt}) para tu área.`
      : `Tu pedido ${folioTxt} ha sido enviado por ${originSender}. Listo para recibir.`;
    targetScreen = 'recibir';
    matchFn = (tokenUser) => {
      const uName = String(tokenUser.username || '').toLowerCase().trim();
      return canUserReceive(afterData, tokenUser) && uName !== dispUser;
    };
  } else if (nextEstado === 'recibida_incompleta') {
    const fromTxt = recipientArea ? `${recipientSede} (${recipientArea})` : (recipientSede || 'Sucursal');
    title = 'Reporte de Inconsistencia';
    body = `${fromTxt} reportó faltantes en el pedido ${folioTxt}.`;
    targetScreen = 'despachar';
    matchFn = (tokenUser) => canUserDispatch(afterData, tokenUser);
  } else if (nextEstado === 'faltantes_despachados') {
    title = 'Faltantes Despachados';
    body = `Se enviaron los productos faltantes del pedido ${folioTxt}. Revisa la caja entrante.`;
    targetScreen = 'recibir';
    matchFn = (tokenUser) => canUserReceive(afterData, tokenUser);
  } else if (
    (nextEstado === 'recibida' || nextEstado === 'cerrada_con_faltantes') &&
    (afterData.reporteFaltantes?.length > 0 || afterData.resolucionFaltantes)
  ) {
    const fromTxt = recipientArea ? `${recipientSede} (${recipientArea})` : (recipientSede || 'Sucursal');
    title = nextEstado === 'cerrada_con_faltantes' ? 'Recepción Finalizada' : 'Faltantes Entregados';
    body = nextEstado === 'cerrada_con_faltantes'
      ? `${fromTxt} finalizó la recepción de faltantes con observaciones. El pedido quedó cerrado.`
      : `${fromTxt} confirmó la recepción de faltantes del pedido ${folioTxt}.`;
    targetScreen = 'despachar';
    matchFn = (tokenUser) => canUserDispatch(afterData, tokenUser);
  }

  if (!title || !matchFn) {
    return;
  }

  const tokensSnap = await db.collection('fcm_tokens').get();
  if (tokensSnap.empty) {
    return;
  }

  const targets = [];
  const seenTokens = new Set();

  tokensSnap.docs.forEach((d) => {
    const tokenData = d.data();
    if (!tokenData || !tokenData.token) return;
    if (seenTokens.has(tokenData.token)) return;
    if (matchFn(tokenData)) {
      seenTokens.add(tokenData.token);
      targets.push({ docId: d.id, token: tokenData.token });
    }
  });

  if (targets.length === 0) {
    return;
  }

  const tag = `solicitud_${solicitudId}_${nextEstado}`;
  const url = `/?screen=${encodeURIComponent(targetScreen)}&orderId=${encodeURIComponent(solicitudId)}`;

  const invalidTokenDocIds = [];
  const BATCH_SIZE = 500;

  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const chunk = targets.slice(i, i + BATCH_SIZE);
    const response = await messaging.sendEachForMulticast({
      tokens: chunk.map((t) => t.token),
      data: {
        title,
        body,
        screen: targetScreen,
        orderId: solicitudId,
        tag,
        url
      },
      webpush: {
        headers: {
          Urgency: 'high',
          TTL: '86400'
        }
      }
    });

    response.responses.forEach((res, idx) => {
      if (!res.success && res.error) {
        const code = res.error.code;
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          invalidTokenDocIds.push(chunk[idx].docId);
        }
      }
    });
  }

  if (invalidTokenDocIds.length > 0) {
    await Promise.all(
      invalidTokenDocIds.map((docId) => db.collection('fcm_tokens').doc(docId).delete().catch(() => {}))
    );
  }
});
