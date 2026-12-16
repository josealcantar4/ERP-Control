/**
 * Lógica pura de consolidación global multi-bloque para Inventario Físico.
 * Suma primero todas las cantidades contadas por EAN entre todos los bloques y usuarios
 * (incluidos escaneos fuera de bloque y parciales) antes de comparar contra existenciaPos.
 */

function roundQty(num) {
  const n = Number(num || 0);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(4));
}

/**
 * Consolida los conteos de todos los bloques + ajustes manuales finales del anfitrión.
 * @param {Object} params
 * @param {{ depts: string[], bloques: Array, itemsMap: Map }} params.hydratedCatalog
 * @param {Array<{ bloqueId: string, bloqueLabel?: string, updatedBy?: string, entries: Array }>} params.blockCountsList
 * @param {Object<string, number>} params.manualAdjustments Mapa opcional { [ean]: cantidadFinalManual }
 */
export function consolidateInventory({
  hydratedCatalog,
  blockCountsList = [],
  manualAdjustments = {}
}) {
  const itemsMap = hydratedCatalog?.itemsMap instanceof Map ? hydratedCatalog.itemsMap : new Map();
  const blocksLabelMap = new Map((hydratedCatalog?.bloques || []).map(b => [b.id, b.label]));

  // 1. Acumular globalmente por EAN a través de TODOS los bloques y usuarios
  const globalCountsByEan = new Map();

  for (const blk of blockCountsList) {
    const blkId = blk.bloqueId || '';
    const blkLabel = blk.bloqueLabel || blocksLabelMap.get(blkId) || blkId;
    const entries = Array.isArray(blk.entries) ? blk.entries : [];

    for (const row of entries) {
      // Formato compacto de entrada: [ean, contado, primerConteo, reconteo, esParcial, fueraDeBloque, nota, etiqueta]
      const ean = String(row[0] ?? '').trim();
      if (!ean) continue;
      const contado = roundQty(row[1]);
      const esParcial = Boolean(row[4]);
      const fueraDeBloque = Boolean(row[5]);
      const nota = String(row[6] ?? '').trim();
      const etiqueta = String(row[7] ?? '').trim();

      if (!globalCountsByEan.has(ean)) {
        globalCountsByEan.set(ean, {
          totalContado: 0,
          breakdown: [],
          notas: [],
          etiquetas: [],
          hadParcial: false,
          hadFueraDeBloque: false
        });
      }

      const acc = globalCountsByEan.get(ean);
      acc.totalContado = roundQty(acc.totalContado + contado);
      if (esParcial) acc.hadParcial = true;
      if (fueraDeBloque) acc.hadFueraDeBloque = true;
      if (nota && !acc.notas.includes(nota)) acc.notas.push(nota);
      if (etiqueta && !acc.etiquetas.includes(etiqueta)) acc.etiquetas.push(etiqueta);
      acc.breakdown.push({
        bloqueId: blkId,
        bloqueLabel: blkLabel,
        usuario: blk.updatedBy || '',
        cantidad: contado,
        fueraDeBloque,
        esParcial
      });
    }
  }

  // 2. Recorrer catálogo completo y EANs externos (si existiera alguno no listado)
  const allEans = new Set([...itemsMap.keys(), ...globalCountsByEan.keys()]);
  const deptStatsMap = new Map();

  const ensureDeptStat = (deptName) => {
    const key = deptName || 'Sin departamento';
    if (!deptStatsMap.has(key)) {
      deptStatsMap.set(key, {
        departamento: key,
        clavesTotales: 0,
        clavesEsperadas: 0,
        escaneadas: 0,
        exactas: 0,
        faltantes: 0,
        sobrantes: 0,
        sobrantesCero: 0,
        noEscaneadas: 0,
        negativosPos: 0,
        unidadesEsperadas: 0,
        unidadesContadas: 0,
        diferenciaUnidades: 0
      });
    }
    return deptStatsMap.get(key);
  };

  const inconsistencias = [];
  let exactos = 0;
  let faltantesCount = 0;
  let sobrantesCount = 0;
  let sobrantesCeroCount = 0;
  let noEscaneadosCount = 0;
  let negativosPosCount = 0;
  let totalConExistencia = 0;
  let totalEscaneadosUnicos = 0;
  let unidadesEsperadas = 0;
  let unidadesContadas = 0;

  for (const ean of allEans) {
    const catalogItem = itemsMap.get(ean);
    const countedAcc = globalCountsByEan.get(ean);
    const hasManualOverride = Object.prototype.hasOwnProperty.call(manualAdjustments, ean);

    const existenciaPos = catalogItem ? roundQty(catalogItem.existenciaPos) : 0;
    const departamento = catalogItem?.departamento || 'Sin departamento';
    const descripcion = catalogItem?.descripcion || 'PRODUCTO FUERA DE CATÁLOGO POS';
    const bloqueId = catalogItem?.bloqueId || countedAcc?.breakdown?.[0]?.bloqueId || '';

    const rawContado = countedAcc ? countedAcc.totalContado : 0;
    const contadoGlobal = hasManualOverride ? roundQty(manualAdjustments[ean]) : rawContado;
    const wasCounted = Boolean(countedAcc) || hasManualOverride;

    const deptStat = ensureDeptStat(departamento);
    deptStat.clavesTotales += 1;

    if (existenciaPos > 0) {
      totalConExistencia += 1;
      unidadesEsperadas = roundQty(unidadesEsperadas + existenciaPos);
      deptStat.clavesEsperadas += 1;
      deptStat.unidadesEsperadas = roundQty(deptStat.unidadesEsperadas + existenciaPos);
    }
    if (existenciaPos < 0) {
      negativosPosCount += 1;
      deptStat.negativosPos += 1;
    }
    if (wasCounted) {
      totalEscaneadosUnicos += 1;
      deptStat.escaneadas += 1;
    }
    unidadesContadas = roundQty(unidadesContadas + contadoGlobal);
    deptStat.unidadesContadas = roundQty(deptStat.unidadesContadas + contadoGlobal);

    const diferencia = roundQty(contadoGlobal - existenciaPos);
    deptStat.diferenciaUnidades = roundQty(deptStat.diferenciaUnidades + diferencia);

    let tipo = null;

    if (existenciaPos < 0) {
      tipo = 'negativo_pos';
    } else if (existenciaPos === 0) {
      if (contadoGlobal > 0) {
        tipo = 'sobrante_cero';
        sobrantesCeroCount += 1;
        deptStat.sobrantesCero += 1;
      }
    } else {
      // existenciaPos > 0
      if (!wasCounted) {
        tipo = 'no_escaneado';
        noEscaneadosCount += 1;
        deptStat.noEscaneadas += 1;
      } else if (Math.abs(diferencia) < 1e-6) {
        exactos += 1;
        deptStat.exactas += 1;
      } else if (diferencia < 0) {
        tipo = 'faltante';
        faltantesCount += 1;
        deptStat.faltantes += 1;
      } else {
        tipo = 'sobrante';
        sobrantesCount += 1;
        deptStat.sobrantes += 1;
      }
    }

    if (tipo) {
      inconsistencias.push({
        ean,
        descripcion,
        departamento,
        bloqueId,
        existenciaPos,
        contadoGlobal,
        rawContado,
        ajusteManual: hasManualOverride,
        diferencia,
        tipo,
        etiquetas: countedAcc?.etiquetas || [],
        notas: countedAcc?.notas || [],
        hadFueraDeBloque: Boolean(countedAcc?.hadFueraDeBloque),
        hadParcial: Boolean(countedAcc?.hadParcial),
        desglose: countedAcc?.breakdown || []
      });
    }
  }

  // Ordenar inconsistencias: primero faltantes/sobrantes activos, luego no escaneados, luego sobrantes 0 / negativos
  const orderWeight = {
    faltante: 1,
    sobrante: 2,
    sobrante_cero: 3,
    negativo_pos: 4,
    no_escaneado: 5
  };
  inconsistencias.sort((a, b) => {
    const wa = orderWeight[a.tipo] || 9;
    const wb = orderWeight[b.tipo] || 9;
    if (wa !== wb) return wa - wb;
    const deptCmp = a.departamento.localeCompare(b.departamento);
    if (deptCmp !== 0) return deptCmp;
    return a.descripcion.localeCompare(b.descripcion);
  });

  const resumenDepartamentos = Array.from(deptStatsMap.values()).sort(
    (a, b) => b.clavesEsperadas - a.clavesEsperadas || a.departamento.localeCompare(b.departamento)
  );

  const kpis = {
    totalCatalogo: itemsMap.size,
    totalConExistencia,
    totalEscaneadosUnicos,
    exactos,
    faltantesCount,
    sobrantesCount,
    sobrantesCeroCount,
    noEscaneadosCount,
    negativosPosCount,
    unidadesEsperadas,
    unidadesContadas,
    diferenciaNeta: roundQty(unidadesContadas - unidadesEsperadas),
    totalInconsistencias: inconsistencias.length
  };

  return {
    kpis,
    resumenDepartamentos,
    inconsistencias
  };
}

export function formatDurationMs(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (totalSec <= 0) return '-';
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export function formatAvgSeconds(sec) {
  const val = Number(sec || 0);
  if (!Number.isFinite(val) || val <= 0) return '-';
  if (val >= 60) {
    const mins = Math.floor(val / 60);
    const rem = Math.round(val % 60);
    return `${mins}m ${String(rem).padStart(2, '0')}s/prod`;
  }
  return `${val.toFixed(1)} s/prod`;
}

/**
 * Calcula las marcas de tiempo globales y por bloque (desde el 1er escaneo hasta fin de bloque),
 * duración total, tiempo acumulado de conteo y promedio por producto escaneado.
 */
export function computeTimingMetrics({ sessionDoc, consolidation, closedAtIso = '' }) {
  const bloquesMap = sessionDoc?.bloques || {};
  const effectiveCloseIso = closedAtIso || sessionDoc?.cerradoEn || new Date().toISOString();

  const resumenBloques = Object.values(bloquesMap)
    .map((blk) => {
      const escaneados = Number(blk.escaneados || 0);
      const primerEscaneoEn = blk.primerEscaneoEn || '';
      const finEn = blk.cerradoForzado
        ? (blk.ultimoEscaneoEn || blk.completadoEn || (primerEscaneoEn ? effectiveCloseIso : ''))
        : (blk.completadoEn || blk.ultimoEscaneoEn || (primerEscaneoEn ? effectiveCloseIso : ''));

      let duracionMs = 0;
      if (primerEscaneoEn && finEn) {
        const startMs = Date.parse(primerEscaneoEn);
        const endMs = Date.parse(finEn);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          duracionMs = endMs - startMs;
        }
      } else if (Number(blk.duracionMs || 0) > 0) {
        duracionMs = Number(blk.duracionMs);
      }

      const promedioSegPorProducto = escaneados > 0 && duracionMs > 0
        ? Number((duracionMs / 1000 / escaneados).toFixed(2))
        : 0;

      return {
        id: blk.id || '',
        label: blk.label || blk.id || '-',
        dept: blk.dept || '',
        responsable: blk.asignadoNombre || '-',
        estado: blk.estado || 'disponible',
        cerradoForzado: Boolean(blk.cerradoForzado),
        esperados: Number(blk.esperados || 0),
        escaneados,
        primerEscaneoEn,
        finEn,
        duracionMs,
        promedioSegPorProducto
      };
    })
    .sort((a, b) => {
      if (a.primerEscaneoEn && b.primerEscaneoEn) {
        return a.primerEscaneoEn.localeCompare(b.primerEscaneoEn);
      }
      if (a.primerEscaneoEn) return -1;
      if (b.primerEscaneoEn) return 1;
      return a.label.localeCompare(b.label);
    });

  let earliestStartMs = Infinity;
  let latestEndMs = 0;
  let tiempoAcumuladoMs = 0;
  let totalEscaneadosBloques = 0;

  for (const b of resumenBloques) {
    if (b.primerEscaneoEn) {
      const s = Date.parse(b.primerEscaneoEn);
      if (Number.isFinite(s) && s < earliestStartMs) earliestStartMs = s;
    }
    if (b.finEn) {
      const e = Date.parse(b.finEn);
      if (Number.isFinite(e) && e > latestEndMs) latestEndMs = e;
    }
    if (b.duracionMs > 0) {
      tiempoAcumuladoMs += b.duracionMs;
      totalEscaneadosBloques += b.escaneados;
    }
  }

  const primerEscaneoEn = Number.isFinite(earliestStartMs)
    ? new Date(earliestStartMs).toISOString()
    : (sessionDoc?.creadoEn || '');

  const closeMs = Date.parse(effectiveCloseIso);
  const finalEndMs = latestEndMs > 0
    ? (Number.isFinite(closeMs) ? Math.max(latestEndMs, closeMs) : latestEndMs)
    : (Number.isFinite(closeMs) ? closeMs : 0);
  const ultimoCierreEn = finalEndMs > 0 ? new Date(finalEndMs).toISOString() : effectiveCloseIso;

  const duracionSesionMs = Number.isFinite(earliestStartMs) && finalEndMs >= earliestStartMs
    ? finalEndMs - earliestStartMs
    : tiempoAcumuladoMs;

  const totalEscaneados = totalEscaneadosBloques > 0
    ? totalEscaneadosBloques
    : Number(consolidation?.kpis?.totalEscaneadosUnicos || 0);

  const promedioSegPorProducto = totalEscaneados > 0 && tiempoAcumuladoMs > 0
    ? Number((tiempoAcumuladoMs / 1000 / totalEscaneados).toFixed(2))
    : 0;

  return {
    tiempos: {
      primerEscaneoEn,
      ultimoCierreEn,
      duracionSesionMs,
      tiempoAcumuladoMs,
      totalEscaneados,
      promedioSegPorProducto
    },
    resumenBloques
  };
}
