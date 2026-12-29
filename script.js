"use strict";

    let sb = window.sb; // Atualizado novamente nos carregamentos para evitar falha se Supabase iniciar depois do script.
    const $ = id => document.getElementById(id);

    let currentUser = null;
    let currentProfile = null;
    let allDashboards = [];
    let adminUsers = [];
    let supervisorPermissionsReady = false;
    let currentAccess = { module_keys: [], subsedes: [], dashboard_ids: [] };

    const SUB_VIEW = "vw_substituicoes_bi";
    const SUB_PAGE_SIZE = 20;
    const EAD_TABLE = "ead_analise_geografica";
    const PRESENCIAL_GEO_TABLE = "presencial_cursos_geografica";
    const EAD_PAGE_SIZE = 20;
    const PRESENCIAL_PROTOCOLOS_TABLE = "presencial_protocolos_documentos";
    const PRESENCIAL_TURMAS_TABLE = "presencial_turmas_status";
    let presencialTurmasCache = new Map();
    const PRESENCIAL_PROTOCOLOS_BUCKET = "presencial-protocolos";
    let presencialProtocolosCache = new Map();
    let presencialProtocolosTabelaDisponivel = false;
    let presencialUltimaConsulta = null;
    let presencialUltimaBusca = "";

    const SUB_FIELDS = [
      "id", "subsede", "cidade", "angariador", "jovem", "empresa", "motivo",
      "situacao_substituicao", "status_da_substituicao", "jovem_foi_substituido",
      "jovem_substituto", "inicio_substituto", "fim_substituto",
      "data_desligamento", "mes_ano_desligamento", "periodo",
      "mes_da_substituicao", "dias_ate_substituicao", "dentro_do_prazo",
      "faixa_de_atraso", "prioridade", "inicio_fechamento", "fim_fechamento",
      "periodo_fechamento", "mes_fechamento", "numero_mes_fechamento",
      "ano_fechamento", "mes_fechamento_da_substituicao",
      "fechamento_da_substituicao", "dias_pendentes", "dias_em_aberto",
      "substituido_em_outro_fechamento", "ultima_atualizacao"
    ];

    const EAD_FIELDS = [
      "id", "municipio", "uf", "potencial_cota", "latitude_municipio",
      "longitude_municipio", "ponto_mais_proximo", "uf_ponto", "tipo_ponto",
      "subsede_responsavel", "distancia_km", "classificacao_distancia",
      "classificacao_potencial", "status_calculo", "atualizado_em",
      "cursos_validados", "protocolos"
    ];

    let subRegistros = [];
    let subGraficos = {};
    let subInicializado = false;
    let subPaginaAtual = 1;

    let eadRegistros = [];
    let presencialGeoRegistros = [];
    let eadInicializado = false;
    let eadPaginaAtual = 1;

    // ==================================================
    // FUNÇÕES GERAIS
    // ==================================================

    function showMessage(id, message, type = "error") {
      const el = $(id);
      if (!el) return;
      el.textContent = message;
      el.className = type === "success" ? "message-success" : "message-error";
    }

    function clearMessage(id) {
      const el = $(id);
      if (el) {
        el.textContent = "";
        el.className = "";
      }
    }

    function setLoading(button, loading, loadingText = "Aguarde...") {
      if (!button) return;

      if (loading) {
        if (!button.dataset.originalText) {
          button.dataset.originalText = button.textContent;
        }
        button.textContent = loadingText;
        button.disabled = true;
      } else {
        button.textContent = button.dataset.originalText || button.textContent;
        button.disabled = false;
        delete button.dataset.originalText;
      }
    }

    function friendlyError(error) {
      const m = error?.message || "";

      if (/invalid login credentials/i.test(m)) return "E-mail ou senha incorretos.";
      if (/email not confirmed/i.test(m)) return "Seu e-mail ainda não foi confirmado.";
      if (/failed to fetch|networkerror/i.test(m)) return "Não foi possível conectar. Confira a internet e o Supabase.";
      if (/permission denied|row-level security|42501/i.test(m)) return "Acesso negado. Confira as políticas de acesso do Supabase.";

      return m || "Ocorreu um erro inesperado.";
    }

    function isSafeDashboardUrl(value) {
      try {
        const u = new URL(value);
        return u.protocol === "https:" || u.protocol === "http:";
      } catch {
        return false;
      }
    }

    function normalize(value) {
      return String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[🔴🟢🟠🔵🟡⚪]/g, "")
        .toLowerCase()
        .trim();
    }

    function valorTexto(value, fallback = "—") {
      return value === null || value === undefined || String(value).trim() === ""
        ? fallback
        : String(value).trim();
    }

    function numeroSeguro(value) {
      if (value === null || value === undefined || value === "") return null;
      const n = Number(String(value).replace(",", "."));
      return Number.isFinite(n) ? n : null;
    }

    function ehSim(value) {
      return ["sim", "yes", "true", "1", "realizado", "substituido"].includes(normalize(value));
    }

    function ehNao(value) {
      return ["nao", "no", "false", "0", "pendente", "nao substituido", "nao realizada"].includes(normalize(value));
    }

    function temValor(value) {
      const v = normalize(value);
      return !!v && ![
        "—", "-", "null", "undefined", "nao", "false", "0",
        "pendente", "nao substituido", "nao realizada"
      ].includes(v);
    }

    // ==================================================
    // EXPORTAR PARA EXCEL (.xlsx de verdade, sem biblioteca externa)
    // baixarExcel("arquivo.xlsx", [{ nome, colunas: [{ titulo, tipo, largura }], linhas: [[...]] }])
    // tipos: texto (padrão), inteiro, numero, moeda, pct (0.25 = 25%), data (AAAA-MM-DD)
    // ==================================================
    const baixarExcel = (() => {
      const crcTabela = (() => {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
          let c = n;
          for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
          t[n] = c >>> 0;
        }
        return t;
      })();
      const crc32 = bytes => {
        let c = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) c = crcTabela[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
      };
      // ZIP simples, sem compressão (o Excel abre normalmente).
      function zip(arquivos) {
        const enc = new TextEncoder(), partes = [], central = [];
        let deslocamento = 0;
        const agora = new Date();
        const hora = (agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1);
        const dia = ((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate();
        arquivos.forEach(({ nome, conteudo }) => {
          const nomeB = enc.encode(nome), dados = enc.encode(conteudo), crc = crc32(dados);
          const local = new DataView(new ArrayBuffer(30));
          [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, hora, 2], [12, dia, 2], [14, crc, 4],
           [18, dados.length, 4], [22, dados.length, 4], [26, nomeB.length, 2], [28, 0, 2]]
            .forEach(([o, v, t]) => t === 4 ? local.setUint32(o, v, true) : local.setUint16(o, v, true));
          const cab = new DataView(new ArrayBuffer(46));
          [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, hora, 2], [14, dia, 2], [16, crc, 4],
           [20, dados.length, 4], [24, dados.length, 4], [28, nomeB.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2],
           [36, 0, 2], [38, 0, 4], [42, deslocamento, 4]]
            .forEach(([o, v, t]) => t === 4 ? cab.setUint32(o, v, true) : cab.setUint16(o, v, true));
          partes.push(new Uint8Array(local.buffer), nomeB, dados);
          central.push(new Uint8Array(cab.buffer), nomeB);
          deslocamento += 30 + nomeB.length + dados.length;
        });
        const tamCentral = central.reduce((s, p) => s + p.length, 0);
        const fim = new DataView(new ArrayBuffer(22));
        [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, arquivos.length, 2], [10, arquivos.length, 2],
         [12, tamCentral, 4], [16, deslocamento, 4], [20, 0, 2]]
          .forEach(([o, v, t]) => t === 4 ? fim.setUint32(o, v, true) : fim.setUint16(o, v, true));
        return new Blob([...partes, ...central, new Uint8Array(fim.buffer)],
          { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      }
      const xml = v => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
        .replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const letra = i => { let s = ""; i++; while (i) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };
      const ESTILO = { cabecalho: 1, moeda: 2, inteiro: 3, pct: 4, numero: 5, data: 6, titulo: 7 };
      const numeroDe = v => {
        if (typeof v === "number") return Number.isFinite(v) ? v : null;
        if (v == null || String(v).trim() === "") return null;
        const t = String(v).replace(/[R$\s%]/g, "");
        const n = Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, ""));
        return Number.isFinite(n) ? n : null;
      };
      function celula(ref, valor, tipo) {
        if (tipo && tipo !== "texto") {
          if (tipo === "data") {
            const m = String(valor ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
            if (m) {
              const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
              return `<c r="${ref}" s="${ESTILO.data}"><v>${serial}</v></c>`;
            }
          } else {
            const n = numeroDe(valor);
            if (n != null) return `<c r="${ref}" s="${ESTILO[tipo] || 0}"><v>${n}</v></c>`;
          }
        }
        if (valor == null || valor === "") return "";
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(valor)}</t></is></c>`;
      }
      function planilha({ colunas, linhas, titulo }) {
        const desloc = titulo ? 2 : 0;
        const larguras = colunas.map((c, i) => c.largura || Math.min(60, Math.max(10,
          String(c.titulo).length + 2, ...linhas.slice(0, 300).map(l => String(l[i] ?? "").length + 2))));
        const cols = larguras.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
        const linhaTitulo = titulo ? `<row r="1"><c r="A1" t="inlineStr" s="${ESTILO.titulo}"><is><t>${xml(titulo)}</t></is></c></row>` : "";
        const cab = `<row r="${desloc + 1}">` + colunas.map((c, i) =>
          `<c r="${letra(i)}${desloc + 1}" t="inlineStr" s="${ESTILO.cabecalho}"><is><t>${xml(c.titulo)}</t></is></c>`).join("") + "</row>";
        const corpo = linhas.map((l, r) => `<row r="${desloc + r + 2}">` +
          colunas.map((c, i) => celula(`${letra(i)}${desloc + r + 2}`, l[i], c.tipo)).join("") + "</row>").join("");
        const ultima = `${letra(colunas.length - 1)}${desloc + linhas.length + 1}`;
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${desloc + 1}" topLeftCell="A${desloc + 2}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${cols}</cols><sheetData>${linhaTitulo}${cab}${corpo}</sheetData>
${linhas.length ? `<autoFilter ref="A${desloc + 1}:${ultima}"/>` : ""}</worksheet>`;
      }
      const estilos = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00"/><numFmt numFmtId="165" formatCode="0.0%"/><numFmt numFmtId="166" formatCode="dd/mm/yyyy"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="13"/><color rgb="FF14304F"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF14304F"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="8"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="3" applyNumberFormat="1"/><xf numFmtId="165" applyNumberFormat="1"/><xf numFmtId="4" applyNumberFormat="1"/><xf numFmtId="166" applyNumberFormat="1"/><xf fontId="2" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
      return function baixarExcel(nomeArquivo, abas) {
        const usados = new Set();
        const nomes = abas.map((a, i) => {
          let n = String(a.nome || `Planilha${i + 1}`).replace(/[\[\]:*?/\\]/g, " ").slice(0, 31).trim() || `Planilha${i + 1}`;
          while (usados.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${i + 1}`;
          usados.add(n.toLowerCase());
          return n;
        });
        const arquivos = [
          { nome: "[Content_Types].xml", conteudo: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${abas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
          { nome: "_rels/.rels", conteudo: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
          { nome: "xl/workbook.xml", conteudo: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${nomes.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
          { nome: "xl/_rels/workbook.xml.rels", conteudo: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${abas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${abas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
          { nome: "xl/styles.xml", conteudo: estilos },
          ...abas.map((a, i) => ({ nome: `xl/worksheets/sheet${i + 1}.xml`, conteudo: planilha(a) }))
        ];
        const url = URL.createObjectURL(zip(arquivos));
        const link = document.createElement("a");
        link.href = url;
        link.download = /\.xlsx$/i.test(nomeArquivo) ? nomeArquivo : `${nomeArquivo}.xlsx`;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      };
    })();
    window.baixarExcel = baixarExcel;
    // Exporta tabelas já desenhadas na tela, convertendo "R$ 1.234,56", "87,5%" e números.
    function exportarTabelasHtml(nomeArquivo, tabelas) {
      const converter = texto => {
        const t = String(texto || "").trim();
        if (/^-?R\$\s?[\d.]+(,\d+)?$/.test(t.replace(/\s/g, " ").replace("R$ ", "R$"))) return { tipo: "moeda", v: Number(t.replace(/[^\d,-]/g, "").replace(",", ".")) };
        if (/^-?[\d.]+(,\d+)?\s?%$/.test(t)) return { tipo: "pct", v: Number(t.replace(/[%\s.]/g, "").replace(",", ".")) / 100 };
        if (/^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(t)) return { tipo: t.includes(",") ? "numero" : "inteiro", v: Number(t.replace(/\./g, "").replace(",", ".")) };
        return { tipo: "texto", v: t };
      };
      baixarExcel(nomeArquivo, tabelas.filter(x => x.tabela).map(({ nome, tabela, titulo }) => {
        const cab = [...tabela.querySelectorAll("thead th")].map(th => th.textContent.trim().replace(/\s+/g, " "));
        const linhas = [...tabela.querySelectorAll("tbody tr, tfoot tr")]
          .map(tr => [...tr.children].map(td => { const raw = td.textContent.replace(/\s+/g, " ").trim(); return { ...converter(raw), raw }; }))
          .filter(l => l.length === cab.length);
        const tipos = cab.map((_, i) => {
          const t = linhas.map(l => l[i].tipo).filter(x => x !== "texto");
          return t.length && t.length >= linhas.filter(l => l[i].v !== "" && l[i].v !== "—").length ? t[0] : "texto";
        });
        return { nome, titulo, colunas: cab.map((titulo, i) => ({ titulo, tipo: tipos[i] })),
          linhas: linhas.map(l => l.map((c, i) => tipos[i] === "texto" ? c.raw : (c.tipo === "texto" ? null : c.v))) };
      }));
    }
    window.exportarTabelasHtml = exportarTabelasHtml;
    const dataArquivo = () => new Date().toISOString().slice(0, 10);
    window.dataArquivo = dataArquivo;

    // ==================================================
    // FILTROS LEMBRADOS — cada usuário volta com os filtros que deixou
    // (fica salvo só neste navegador). Uso:
    //   const f = lembrarFiltros("carteira", ["id1", "id2"]);
    //   ...depois de preencher as opções dos selects: f.restaurar();
    // ==================================================
    function lembrarFiltros(modulo, ids) {
      const chave = () => `portal-filtros:${currentUser?.id || "anon"}:${modulo}`;
      const ler = () => { try { return JSON.parse(localStorage.getItem(chave()) || "{}"); } catch (_) { return {}; } };
      const salvar = () => {
        const valores = {};
        ids.forEach(id => { const e = $(id); if (e && e.value) valores[id] = e.value; });
        try { localStorage.setItem(chave(), JSON.stringify(valores)); } catch (_) { /* navegador sem armazenamento */ }
      };
      ids.forEach(id => {
        const e = $(id);
        if (!e) return;
        e.addEventListener(e.tagName === "SELECT" ? "change" : "input", salvar);
      });
      return {
        // Devolve true se algum filtro foi restaurado.
        restaurar() {
          const salvos = ler();
          let mudou = false;
          ids.forEach(id => {
            const e = $(id), v = salvos[id];
            if (!e || v == null || e.value === v) return;
            if (e.tagName === "SELECT" && ![...e.options].some(o => o.value === v)) return;
            e.value = v;
            mudou = true;
          });
          return mudou;
        },
        salvar,
        limpar() { try { localStorage.removeItem(chave()); } catch (_) { /* sem armazenamento */ } }
      };
    }
    window.lembrarFiltros = lembrarFiltros;

    function definirMensagemSubstituicoes(message, type = "success") {
      const el = $("substituicoes-message");
      if (!el) return;
      el.textContent = message;
      el.className = type === "error" ? "message-error" : "message-success";
    }

    // ==================================================
    // PADRONIZAÇÃO DAS SUBSEDES
    // Cada nome encontrado nas bases aponta para:
    //  - subsede: nome padrão exibido nos filtros e tabelas;
    //  - regional: grupo usado pelas metas (ex.: Cascavel e Foz do Iguaçu
    //    entram na meta de Oeste do Paraná).
    // A lista oficial fica na tabela public.subsede_mapa (editável pelo admin).
    // Esta lista abaixo é usada se a tabela ainda não existir.
    // Atenção: EaD/Presencial não usam este mapa, para não mudar as chaves
    // das turmas e dos protocolos já salvos.
    // ==================================================
    const SUBSEDE_MAPA_PADRAO = [
      ["Ambiente Digital", "EAD Global", "EAD Global"],
      ["EAD - SÃO PAULO", "EAD Global", "EAD Global"],
      ["EAD GLOBAL Estados", "EAD Global", "EAD Global"],
      ["Blumenau", "Blumenau", "Blumenau"],
      ["Campos Gerais", "Campos Gerais", "Campos Gerais"],
      ["Ponta Grossa", "Campos Gerais", "Campos Gerais"],
      ["Cascavel", "Cascavel", "Oeste do Paraná"],
      ["Foz do Iguaçu", "Foz do Iguaçu", "Oeste do Paraná"],
      ["Oeste do Paraná", "Oeste do Paraná", "Oeste do Paraná"],
      ["Chapecó", "Chapecó", "Chapecó"],
      ["Curitiba", "Curitiba", "Curitiba"],
      ["Polos Curitiba", "Polos Curitiba", "Curitiba"],
      ["Florianópolis", "Grande Florianópolis", "Grande Florianópolis"],
      ["Grande Florianópolis", "Grande Florianópolis", "Grande Florianópolis"],
      ["Grande Floripa", "Grande Florianópolis", "Grande Florianópolis"],
      ["Guarapuava", "Guarapuava", "Guarapuava"],
      ["Guarapuva", "Guarapuava", "Guarapuava"],
      ["Itajaí", "Foz do Itajaí", "Joinville e Itajaí"],
      ["Foz do Itajaí", "Foz do Itajaí", "Joinville e Itajaí"],
      ["Joinville", "Joinville", "Joinville e Itajaí"],
      ["Joinville e Itajai", "Joinville e Itajaí", "Joinville e Itajaí"],
      ["Joinville+Itajaí", "Joinville e Itajaí", "Joinville e Itajaí"],
      ["Londrina", "Londrina", "Londrina"],
      ["Maringá", "Maringá", "Maringá"]
    ];
    let subsedeMapa = new Map(), subsedeOriginais = [];

    function chaveNomeSubsede(value) {
      return normalize(value).replace(/\s+/g, " ");
    }

    function definirMapaSubsedes(linhas) {
      const mapa = new Map();
      linhas.forEach(([original, subsede, regional]) => {
        const chave = chaveNomeSubsede(original);
        if (chave && subsede) mapa.set(chave, { subsede, regional: regional || subsede });
      });
      // O próprio nome padrão também é reconhecido.
      [...mapa.values()].forEach(item => {
        const chave = chaveNomeSubsede(item.subsede);
        if (!mapa.has(chave)) mapa.set(chave, item);
      });
      subsedeMapa = mapa;
      subsedeOriginais = linhas.map(([original]) => String(original || "").trim()).filter(Boolean);
    }
    definirMapaSubsedes(SUBSEDE_MAPA_PADRAO);

    async function carregarMapaSubsedes() {
      try {
        const { data, error } = await sb.from("subsede_mapa")
          .select("nome_original, subsede, regional_meta");
        if (error) throw error;
        if (data?.length) {
          definirMapaSubsedes(data.map(r => [r.nome_original, r.subsede, r.regional_meta]));
        }
      } catch (error) {
        console.warn("Tabela subsede_mapa não encontrada; usando a lista padrão do portal.", error?.message || error);
      }
    }

    // Estado de cada subsede (filtro por região). O que não é SC nem EAD é PR.
    const UF_SUBSEDES_SC = ["blumenau", "chapeco", "grande florianopolis", "florianopolis", "grande floripa", "joinville", "joinville e itajai", "joinville itajai", "foz do itajai", "itajai", "criciuma", "palhoca", "sao jose"];
    const NOME_ESTADO_SUBSEDE = { PR: "Paraná", SC: "Santa Catarina", EAD: "EAD Global" };
    function estadoDaSubsede(nome) {
      const n = normalize(String(nome || "")).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
      if (/^ead\b|ead global|ambiente digital/.test(n)) return "EAD";
      return UF_SUBSEDES_SC.includes(n) ? "SC" : "PR";
    }
    window.estadoDaSubsede = estadoDaSubsede;

    // Liga o consultor do portal ao nome curto da planilha "Carteira Subsede" ("Michele" ↔ "Marilda Michele Leonor").
    // 1) nome igual (ou "Outros nomes"); 2) todas as palavras do nome da planilha estão no nome do portal, na mesma subsede.
    function casarResumoConsultor(linhas, nomesPortal, subsedesPortal) {
      const n = v => normalize(String(v || "")).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
      const sub = v => n(subsedePadrao(v || "")).replace(/ /g, "");
      const meus = nomesPortal.map(n).filter(Boolean);
      const subs = new Set(subsedesPortal.filter(Boolean).map(sub));
      const exato = linhas.filter(r => meus.includes(n(r.consultor)));
      if (exato.length) return exato;
      const palavras = meus.map(m => new Set(m.split(" ")));
      const cabe = r => { const p = n(r.consultor).split(" ").filter(Boolean); return p.length && palavras.some(w => p.every(x => w.has(x))); };
      const cand = linhas.filter(cabe);
      const naSubsede = cand.filter(r => subs.has(sub(r.subsede)));
      if (naSubsede.length) return naSubsede;
      // Fora da subsede, só nome com 2+ palavras e único (ex.: "Eduardo Gusmão"); nome de uma palavra só ("Elaine")
      // precisa ser da mesma subsede — ou o administrador coloca em "Outros nomes".
      const unico = new Set(cand.map(r => n(r.consultor) + "|" + sub(r.subsede))).size === 1;
      return unico && n(cand[0].consultor).split(" ").length >= 2 ? cand : [];
    }
    window.casarResumoConsultor = casarResumoConsultor;

    function subsedePadrao(value) {
      const original = String(value ?? "").trim();
      return subsedeMapa.get(chaveNomeSubsede(original))?.subsede || original;
    }

    function regionalMeta(value) {
      const original = String(value ?? "").trim();
      return subsedeMapa.get(chaveNomeSubsede(original))?.regional || subsedePadrao(original);
    }

    window.subsedePadrao = subsedePadrao;
    window.regionalMeta = regionalMeta;

    // ==================================================
    // RESUMO DO DIA (página inicial)
    // Cada módulo, depois de carregar, envia seus números e alertas para cá.
    // Só aparecem as áreas que o usuário tem permissão de ver.
    // ==================================================
    const resumoInicio = new Map();

    function atualizarResumoInicio(chave, dados) {
      resumoInicio.set(chave, dados);
      renderizarResumoInicio();
    }
    window.atualizarResumoInicio = atualizarResumoInicio;

    function renderizarResumoInicio() {
      const secao = $("inicio-resumo");
      if (!secao) return;
      const ordem = ["meus", "carteira", "vagas", "substituicoes"];
      const itens = ordem.map(k => resumoInicio.get(k)).filter(Boolean);
      secao.hidden = !itens.length;
      const cards = itens.flatMap(i => i.cards || []);
      const alertas = itens.flatMap(i => i.alertas || [])
        .sort((a, b) => (a.nivel === "alto" ? 0 : 1) - (b.nivel === "alto" ? 0 : 1));

      $("inicio-cards").innerHTML = cards.map(c => `
        <a class="inicio-card ${c.tom ? "tom-" + c.tom : ""}" href="${escaparHTML(c.alvo)}">
          <span>${escaparHTML(c.titulo)}</span>
          <strong>${escaparHTML(typeof c.valor === "number" ? c.valor.toLocaleString("pt-BR") : c.valor)}</strong>
          <small>${escaparHTML(c.detalhe || "")}</small>
        </a>`).join("");
      $("inicio-alertas-lista").innerHTML = alertas.length
        ? alertas.map(a => `<li class="inicio-alerta nivel-${escaparHTML(a.nivel || "medio")}">
            <a href="${escaparHTML(a.alvo)}"><span class="inicio-alerta-icone" aria-hidden="true">${a.nivel === "alto" ? "●" : "▲"}</span>${escaparHTML(a.texto)}</a></li>`).join("")
        : '<li class="inicio-alerta-vazio">✓ Nenhum alerta no momento.</li>';
    }

    // ==================================================
    // SESSÃO E LOGIN
    // ==================================================

    if (!sb) {
      showMessage("login-message", "O Supabase não foi configurado. Confira o arquivo config.js.");
    } else {
      iniciarPortal();
    }

    async function iniciarPortal() {
      try {
        const { data, error } = await sb.auth.getSession();
        if (error) throw error;

        if (data.session) await atualizarPortal();
        else mostrarLogin();
      } catch (error) {
        console.error(error);
        mostrarLogin();
        showMessage("login-message", friendlyError(error));
      }

      sb.auth.onAuthStateChange((event, session) => {
        // O Supabase também emite SIGNED_IN ao voltar para a aba;
        // só recarrega o portal se for outro usuário.
        if (event === "SIGNED_IN" && session && session.user?.id !== currentUser?.id) {
          setTimeout(() => atualizarPortal(), 0);
        }

        if (event === "SIGNED_OUT") {
          // Recarrega a página para limpar Metas, Estágio, Carteira, Vagas e
          // qualquer outro dado em memória antes do próximo login.
          mostrarLogin();
          window.location.reload();
          return;
        }
      });
    }

    function mostrarLogin() {
      [
        "portal-section", "admin-section", "admin-nav-link",
        "substituicoes-section", "substituicoes-nav-link",
        "ead-section", "ead-nav-link", "metas-aprendiz-section", "metas-aprendiz-nav-link", "metas-estagio-section", "metas-estagio-nav-link", "carteira-consultores-section", "carteira-consultores-nav-link",
        "meus-resultados-section", "meus-resultados-nav-link",
        "projecao-section", "projecao-nav-link",
        "contatos-section", "contatos-nav-link",
        "termos-section", "termos-nav-link",
        "receptivos-section", "receptivos-nav-link",
        "central-section", "central-nav-link",
        "parceiro-section", "parceiro-nav-link"
      ].forEach(id => {
        if ($(id)) $(id).hidden = true;
      });

      if ($("login-section")) $("login-section").hidden = false;
      if ($("user-email")) $("user-email").textContent = "";
    }

    function mostrarPortal() {
      if ($("login-section")) $("login-section").hidden = true;
      if ($("portal-section")) $("portal-section").hidden = false;
      if ($("user-email")) $("user-email").textContent = currentUser?.email || "";
    }

    if ($("login-form")) {
      $("login-form").addEventListener("submit", async event => {
        event.preventDefault();
        clearMessage("login-message");

        const button = event.submitter;
        setLoading(button, true, "Entrando...");

        try {
          const email = $("email")?.value.trim();
          const password = $("password")?.value;

          if (!email || !password) throw new Error("Informe seu e-mail e sua senha.");

          const { error } = await sb.auth.signInWithPassword({ email, password });
          if (error) throw error;

          await atualizarPortal();
        } catch (error) {
          showMessage("login-message", friendlyError(error));
        } finally {
          setLoading(button, false);
        }
      });
    }

    if ($("logout-btn")) {
      $("logout-btn").addEventListener("click", async () => {
        try {
          const { error } = await sb.auth.signOut({ scope: "local" });
          if (error) throw error;
          mostrarLogin();
        } catch (error) {
          showMessage("dashboard-message", friendlyError(error));
        }
      });
    }

    // Login pelo formulário e evento SIGNED_IN chamavam esta função ao mesmo
    // tempo, e os cards de dashboards apareciam duplicados.
    let atualizacaoPortalEmAndamento = null;
    function atualizarPortal() {
      if (!atualizacaoPortalEmAndamento) {
        atualizacaoPortalEmAndamento = executarAtualizacaoPortal()
          .finally(() => { atualizacaoPortalEmAndamento = null; });
      }
      return atualizacaoPortalEmAndamento;
    }

    async function executarAtualizacaoPortal() {
      try {
        const { data: { user }, error: userError } = await sb.auth.getUser();
        if (userError) throw userError;
        if (!user) return mostrarLogin();

        currentUser = user;

        const { data: profile, error: profileError } = await sb
          .from("profiles")
          .select("id, email, role")
          .eq("id", user.id)
          .maybeSingle();

        if (profileError) throw profileError;
        if (!profile) throw new Error("Seu perfil não foi encontrado na tabela profiles.");

        currentProfile = profile;
        currentAccess = { module_keys: [], subsedes: [], dashboard_ids: [] };

        // Para usuários não administradores, carrega as permissões antes de montar o menu.
        // Em caso de falha, aplica acesso mínimo (fail closed), sem liberar módulos por engano.
        if (profile.role !== "admin") {
          try {
            const access = await adminCall("get_my_access");
            currentAccess = {
              module_keys: Array.isArray(access.module_keys) ? access.module_keys : [],
              subsedes: Array.isArray(access.subsedes) ? access.subsedes : [],
              dashboard_ids: Array.isArray(access.dashboard_ids) ? access.dashboard_ids.map(String) : []
            };
            // Projeção de meta liberada pela tabela própria (projecao_acessos — libera-projecao-v2.sql).
            if (profile.role === "supervisor" && !currentAccess.module_keys.includes("projecao_metas")) {
              const temPj = await sb.from("projecao_acessos").select("user_id").eq("user_id", profile.id || currentUser?.id).maybeSingle()
                .then(r => !!r.data, () => false);
              if (temPj) currentAccess.module_keys.push("projecao_metas");
            }
          } catch (accessError) {
            console.error("Não foi possível carregar as permissões do usuário:", accessError);
            currentAccess = { module_keys: [], subsedes: [], dashboard_ids: [] };
          }
        }

        mostrarPortal();

        const isAdmin = profile.role === "admin";

        if ($("admin-section")) $("admin-section").hidden = !isAdmin;
        if ($("admin-nav-link")) {
          const adminLink = $("admin-nav-link");
          adminLink.hidden = !isAdmin;
          // Mantém Administração como o último item do menu principal.
          // O link continua dentro do mesmo contêiner de navegação.
          if (adminLink.parentElement) {
            adminLink.parentElement.appendChild(adminLink);
          }
        }

        await carregarMapaSubsedes();
        await carregarDashboards();
        if (isAdmin) await carregarAdministracao();
      } catch (error) {
        console.error(error);
        showMessage("dashboard-message", friendlyError(error));
      }
    }

    // ==================================================
    // CONTROLE DE ACESSO POR MÓDULO
    // ==================================================

    // Consultor: só vê "Meus resultados" (os dados dele). Os módulos gerais ficam escondidos.
    const ehConsultor = () => currentProfile?.role === "consultor";
    window.ehConsultor = ehConsultor;

    function moduloPermitido(moduleKey) {
      if (currentProfile?.role === "admin") return true;
      if (ehConsultor()) return false;
      if (currentProfile?.role === "supervisor") {
        return currentAccess.module_keys.includes(moduleKey);
      }
      return Boolean(currentUser);
    }

    function aplicarAcessoVagasAprendiz() {
      const section = $("vagas-aprendiz-section");
      const nav = document.querySelector('a[href="#vagas-aprendiz-section"]');
      const allowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("vagas_aprendiz")) ||
        (!["supervisor", "consultor"].includes(currentProfile?.role) && Boolean(currentUser));
      if (section) section.hidden = !allowed;
      if (nav) nav.hidden = !allowed;
      if (allowed && typeof window.inicializarVagasAprendiz === "function") window.inicializarVagasAprendiz();

      const dashboardsHidden = ehConsultor() || (currentProfile?.role === "supervisor" && !moduloPermitido("dashboards"));
      const dashboardsNav = document.querySelector('a[href="#dashboards"]');
      const dashboardsSection = $("dashboards");
      if (dashboardsNav) dashboardsNav.hidden = dashboardsHidden;
      if (dashboardsSection) dashboardsSection.hidden = dashboardsHidden;

      const carteiraSection = $("carteira-consultores-section");
      const carteiraNav = $("carteira-consultores-nav-link");
      const carteiraAllowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("carteira_consultores")) ||
        (!["supervisor", "consultor"].includes(currentProfile?.role) && Boolean(currentUser));
      if (carteiraSection) carteiraSection.hidden = !carteiraAllowed;
      if (carteiraNav) carteiraNav.hidden = !carteiraAllowed;
      if (carteiraAllowed && typeof window.inicializarCarteiraConsultores === "function") window.inicializarCarteiraConsultores();
    }

    // ==================================================
    // DASHBOARDS E FILTROS
    // ==================================================

    async function carregarDashboards() {
      clearMessage("dashboard-message");

      const grid = $("dashboard-grid");
      if (!grid) return;

      const { data, error } = await sb
        .from("dashboards")
        .select("id, name, description, category, url")
        .order("name");

      if (error) throw error;
      grid.replaceChildren();

      const dashboardRows = data || [];
      if (currentProfile?.role === "admin") {
        allDashboards = dashboardRows;
      } else {
        const dashboardModuleAllowed = currentProfile?.role !== "supervisor" ||
          moduloPermitido("dashboards");
        const permittedIds = new Set((currentAccess.dashboard_ids || []).map(String));
        allDashboards = dashboardModuleAllowed
          ? dashboardRows.filter(d => permittedIds.has(String(d.id)))
          : [];
      }

      allDashboards.forEach(d => {
        const card = document.createElement("article");
        card.className = "dashboard-card";

        const title = document.createElement("h3");
        title.textContent = d.name || "Dashboard sem nome";

        const desc = document.createElement("p");
        desc.textContent = d.description || "";

        const cat = document.createElement("p");
        cat.className = "card-category";
        cat.dataset.category = d.category || "outros";
        cat.textContent = "Categoria: " + (d.category || "Outros");

        card.append(title, desc, cat);

        if (isSafeDashboardUrl(d.url)) {
          const link = document.createElement("a");
          link.href = d.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = "Abrir dashboard";
          card.append(link);
        } else {
          const warning = document.createElement("p");
          warning.textContent = "URL do dashboard inválida.";
          card.appendChild(warning);
        }

        grid.appendChild(card);
      });

      if ($("summary-total")) $("summary-total").textContent = String(allDashboards.length);

      if ($("summary-categories")) {
        $("summary-categories").textContent = String(
          new Set(allDashboards.map(d => normalize(d.category || "outros"))).size
        );
      }

      aplicarFiltrosDashboards();
      renderizarDashboardsAdministrativos();
      aplicarAcessoVagasAprendiz();
      configurarAcessoSubstituicoes();
      configurarAcessoEaD();
      configurarParceiro().catch(error => console.warn("Parceiros:", error));
      configurarRegistroAcessos();
      configurarAcessoMetasAprendiz();
      configurarAcessoMetasEstagio();
      if (typeof window.configurarMeusResultados === "function") window.configurarMeusResultados();
      if (typeof window.configurarProjecao === "function") window.configurarProjecao();
      if (typeof window.configurarTermos === "function") window.configurarTermos();
      if (typeof window.configurarReceptivos === "function") window.configurarReceptivos();
      if (typeof window.configurarCentral === "function") window.configurarCentral();
      if (typeof window.carregarAtividadesConsultores === "function") window.carregarAtividadesConsultores();
      if (typeof window.mostrarUltimaAtualizacao === "function") window.mostrarUltimaAtualizacao().catch(() => {});
    }

    function aplicarFiltrosDashboards() {
      const grid = $("dashboard-grid");
      if (!grid) return;

      const term = normalize($("dashboard-search")?.value || "");
      const category = normalize($("category-filter")?.value || "");
      let visible = 0;

      [...grid.querySelectorAll(".dashboard-card")].forEach(card => {
        const matches = normalize(card.innerText).includes(term);
        const categoryMatches = !category ||
          normalize(card.querySelector(".card-category")?.dataset.category) === category;

        card.hidden = !(matches && categoryMatches);
        if (!card.hidden) visible++;
      });

      if ($("filter-empty")) $("filter-empty").hidden = visible > 0;
    }

    if ($("dashboard-search")) $("dashboard-search").addEventListener("input", aplicarFiltrosDashboards);
    if ($("category-filter")) $("category-filter").addEventListener("change", aplicarFiltrosDashboards);

    // ==================================================
    // ADMINISTRAÇÃO E PERMISSÕES
    // ==================================================

    async function adminCall(action, payload = {}) {
      const { data, error } = await sb.functions.invoke("portal-admin", {
        body: { action, ...payload }
      });

      if (error) {
        const status = error.context?.status ? ` (HTTP ${error.context.status})` : "";
        // Mostra o motivo que a Edge Function devolveu (e não só "non-2xx").
        let detalhe = "";
        try { const j = await error.context?.clone?.().json(); detalhe = j?.error || j?.erro || j?.message || ""; } catch (_) {
          try { detalhe = (await error.context?.text?.()) || ""; } catch (__) { /* sem corpo */ }
        }
        throw new Error(`Falha na operação portal-admin${status}: ${detalhe || error.message || "verifique a implantação e os logs da Edge Function."}`);
      }
      if (data?.error) throw new Error(data.error);
      return data;
    }

    // ==================================================
    // RELATÓRIO SEMANAL POR E-MAIL (admin)
    // Tabelas: relatorio_config, relatorio_destinatarios, relatorio_envios
    // Envio: Edge Function "relatorio-semanal" (ver relatorio.sql)
    // ==================================================
    let relatorioIniciado = false;

    function mensagemRelatorio(texto, tipo = "success") {
      const el = $("relatorio-mensagem");
      if (!el) return;
      el.textContent = texto;
      el.className = tipo === "error" ? "message-error" : "message-success";
    }

    function listaSubsedesRelatorio() {
      // Lista oficial: uma opção por regional (Oeste do Paraná já inclui Cascavel e Foz do
      // Iguaçu; Joinville e Itajaí inclui Joinville e Foz do Itajaí). A única exceção é
      // Polos Curitiba, que aparece separada, mas também entra em "Curitiba".
      const nomes = new Set();
      subsedeMapa.forEach(item => {
        nomes.add(item.regional);
        if (item.subsede !== item.regional && /^polos\b/i.test(item.subsede)) nomes.add(item.subsede);
      });
      return [...nomes].filter(Boolean).sort((a, b) => a.localeCompare(b, "pt-BR"));
    }

    async function erroDaFuncao(error, data) {
      let detalhe = data?.error || data?.erro || error?.message || "";
      try { const j = await error?.context?.json(); detalhe = j?.error || j?.erro || detalhe; } catch (_) { /* sem JSON */ }
      if (/Failed to send|not found|404/i.test(detalhe)) detalhe = "a função relatorio-semanal ainda não foi publicada no Supabase";
      return detalhe;
    }

    async function carregarRelatorio() {
      const sel = $("relatorio-previa-subsede");
      if (sel && sel.options.length <= 1) listaSubsedesRelatorio().forEach(n => sel.add(new Option(n, n)));
    }

    // Lista de consultores do PDF: todos os da Carteira, separados por subsede (não depende de abrir a Carteira antes).
    let consultoresRelatorioCarregado = false;
    async function preencherConsultoresRelatorio() {
      const sel = $("relatorio-consultor");
      if (!sel || consultoresRelatorioCarregado) return;
      sel.replaceChildren(new Option("Carregando consultores…", ""));
      const porSub = new Map(), add = (nome, sub) => {
        nome = String(nome || "").trim(); if (!nome) return;
        sub = String(sub || "").trim() || "Sem subsede";
        if (![...porSub.values()].some(s => s.has(nome))) { if (!porSub.has(sub)) porSub.set(sub, new Set()); porSub.get(sub).add(nome); }
      };
      try {
        for (let de = 0; de < 200000; de += 1000) {
          const { data, error } = await sb.from("bi_carteira_consultores").select("consultor,subsede").range(de, de + 999);
          if (error) throw error;
          (data || []).forEach(r => add(r.consultor, r.subsede));
          if (!data || data.length < 1000) break;
        }
      } catch (_) { (typeof window.nomesCarteira === "function" ? window.nomesCarteira() : []).forEach(n => add(n, "")); }
      await sb.from("consultor_acessos").select("nome,subsede").then(r => (r.data || []).forEach(x => add(x.nome, x.subsede)), () => {});
      sel.replaceChildren(new Option(porSub.size ? "PDF de um consultor: escolha na lista…" : "Nenhum consultor encontrado", ""));
      [...porSub.keys()].sort((a, b) => a.localeCompare(b, "pt-BR")).forEach(sub => {
        const g = document.createElement("optgroup"); g.label = sub;
        [...porSub.get(sub)].sort((a, b) => a.localeCompare(b, "pt-BR")).forEach(n => g.appendChild(new Option(n, n)));
        sel.appendChild(g);
      });
      consultoresRelatorioCarregado = porSub.size > 0;
    }

    function configurarRelatorio() {
      if (relatorioIniciado || !$("relatorio-card")) return;
      relatorioIniciado = true;
      preencherConsultoresRelatorio().catch(() => {});
      $("relatorio-baixar-consultor")?.addEventListener("click", async () => {
        const nome = $("relatorio-consultor").value.trim(), botao = $("relatorio-baixar-consultor");
        if (!nome) { mensagemRelatorio("Escolha o consultor na lista.", "error"); return; }
        setLoading(botao, true, "Gerando PDF…");
        try {
          const { data, error } = await sb.functions.invoke("relatorio-semanal", { body: { acao: "baixar_consultor", consultor: nome } });
          if (error || !data?.pdf_base64) throw new Error(await erroDaFuncao(error, data));
          const bytes = Uint8Array.from(atob(data.pdf_base64), c => c.charCodeAt(0));
          const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
          const a = document.createElement("a");
          a.href = url; a.download = data.nome || "relatorio-consultor.pdf"; a.style.display = "none";
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          mensagemRelatorio(`PDF de ${nome} gerado.`);
        } catch (error) {
          mensagemRelatorio(`Não foi possível gerar o PDF: ${error.message}`, "error");
        } finally {
          setLoading(botao, false);
        }
      });
      $("relatorio-baixar")?.addEventListener("click", async () => {
        const botao = $("relatorio-baixar");
        setLoading(botao, true, "Gerando PDF…");
        try {
          const { data, error } = await sb.functions.invoke("relatorio-semanal", { body: { acao: "baixar", subsede: $("relatorio-previa-subsede").value } });
          if (error || !data?.pdf_base64) throw new Error(await erroDaFuncao(error, data));
          // nome do arquivo com a data de hoje
          const bytes = Uint8Array.from(atob(data.pdf_base64), c => c.charCodeAt(0));
          const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
          const a = document.createElement("a");
          a.href = url; a.download = data.nome || "relatorio-semanal.pdf"; a.style.display = "none";
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          mensagemRelatorio("PDF gerado." + (data.avisos?.length ? ` Atenção: ${data.avisos.join("; ")}` : ""));
        } catch (error) {
          mensagemRelatorio(`Não foi possível gerar o PDF: ${error.message}`, "error");
        } finally {
          setLoading(botao, false);
        }
      });
    }

    // ==================================================
    // ACESSO DOS CONSULTORES (admin) — liga o login ao nome na Carteira
    // Tabela: consultor_acessos (ver consultores.sql)
    // ==================================================
    let acessoConsultoresIniciado = false;

    function mensagemAcesso(texto, tipo = "success") {
      const el = $("ca-mensagem");
      if (!el) return;
      el.textContent = texto;
      el.className = tipo === "error" ? "message-error" : "message-success";
    }

    async function carregarAcessoConsultores() {
      if (!$("consultores-acesso-card") || !sb) return;
      const selU = $("ca-usuario");
      if (selU) {
        const atual = selU.value;
        selU.replaceChildren(new Option("Escolha o login", ""));
        adminUsers.filter(u => u.role !== "admin").sort((a, b) => String(a.email).localeCompare(String(b.email)))
          .forEach(u => selU.add(new Option(`${u.email}${u.role === "consultor" ? " (consultor)" : u.role === "supervisor" ? " (supervisor)" : ""}`, u.id)));
        selU.value = atual;
      }
      const selS = $("ca-subsede");
      if (selS && selS.options.length <= 1) listaSubsedesRelatorio().forEach(n => selS.add(new Option(n, n)));
      const nomes = typeof window.nomesCarteira === "function" ? window.nomesCarteira() : [];
      if ($("ca-nomes-lista")) $("ca-nomes-lista").innerHTML = nomes.map(n => `<option value="${n.replace(/"/g, "&quot;")}"></option>`).join("");
      const { data, error } = await sb.from("consultor_acessos").select("*").order("nome");
      if (error) {
        mensagemAcesso(/does not exist|schema cache/i.test(error.message || "")
          ? "Rode o arquivo consultores.sql no Supabase para ativar a área do consultor."
          : friendlyError(error), "error");
        return;
      }
      const emailDe = new Map(adminUsers.map(u => [u.id, u.email]));
      const agendaSt = await sb.from("agenda_status").select("*").then(r => r.error ? null : new Map((r.data || []).map(x => [x.user_id, x])), () => null);
      const agendaCel = c => {
        if (!agendaSt) return "—";
        const st = agendaSt.get(c.user_id), email = c.agenda_email || emailDe.get(c.user_id) || "";
        const quando = st?.ultima_sync ? new Date(st.ultima_sync).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "";
        return `<small>${esc(email)}</small><br>${!st ? '<span class="ca-agenda">Ainda não sincronizou</span>'
          : st.erro ? `<span class="ca-agenda erro" title="${esc(st.erro)}">⚠ ${esc(st.erro.slice(0, 70))}</span>`
          : `<span class="ca-agenda ok">✓ ${quando} · ${st.eventos ?? 0} reunião(ões)</span>`}`;
      };
      const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      $("ca-lista").innerHTML = (data || []).length ? data.map(c => `<tr>
          <td><strong>${esc(c.nome)}</strong></td><td>${esc(emailDe.get(c.user_id) || c.user_id)}</td><td>${esc(c.subsede || "—")}</td>
          <td>${esc((c.outros_nomes || []).join(", ") || "—")}</td>
          <td>${agendaCel(c)}</td>
          <td><div class="ca-botoes"><button type="button" class="relatorio-secundario" data-ca-ver="${esc(c.nome)}">Ver como ele</button>
            <button type="button" class="relatorio-remover" data-ca-remover="${esc(c.user_id)}">Remover</button></div></td></tr>`).join("")
        : '<tr><td colspan="6">Nenhum consultor com acesso ainda.</td></tr>';
    }

    function configurarAcessoConsultores() {
      if (acessoConsultoresIniciado || !$("consultores-acesso-card")) return;
      acessoConsultoresIniciado = true;
      $("ca-nome")?.addEventListener("focus", () => {
        const nomes = typeof window.nomesCarteira === "function" ? window.nomesCarteira() : [];
        if ($("ca-nomes-lista")) $("ca-nomes-lista").innerHTML = nomes.map(n => `<option value="${n.replace(/"/g, "&quot;")}"></option>`).join("");
      });
      $("ca-liberar")?.addEventListener("click", async () => {
        const userId = $("ca-usuario").value, nome = $("ca-nome").value.trim(), subsede = $("ca-subsede").value;
        const outros = $("ca-outros").value.split(",").map(x => x.trim()).filter(Boolean);
        const usuario = adminUsers.find(u => u.id === userId);
        if (!usuario) { mensagemAcesso("Escolha o login do consultor.", "error"); return; }
        if (!nome) { mensagemAcesso("Digite o nome do consultor exatamente como aparece na Carteira.", "error"); return; }
        if (!subsede) { mensagemAcesso("Escolha a subsede do consultor (é ela que define a meta da regional).", "error"); return; }
        const nomesCarteira = typeof window.nomesCarteira === "function" ? window.nomesCarteira() : [];
        if (nomesCarteira.length && !nomesCarteira.some(n => normalize(n) === normalize(nome)) &&
            !window.confirm(`"${nome}" não aparece na Carteira. Liberar mesmo assim? (ele não verá contratos até o nome bater)`)) return;
        const botao = $("ca-liberar");
        setLoading(botao, true, "Liberando…");
        try {
          const agendaEmail = ($("ca-agenda")?.value || "").trim().toLowerCase();
          const registro = { user_id: userId, nome, subsede, outros_nomes: outros };
          if (agendaEmail) registro.agenda_email = agendaEmail;
          let r = await sb.from("consultor_acessos").upsert(registro, { onConflict: "user_id" });
          if (r.error) throw r.error;
          r = await sb.from("profiles").update({ role: "consultor" }).eq("id", userId);
          if (r.error) throw r.error;
          usuario.role = "consultor";
          const extra = "";
          ["ca-nome", "ca-outros", "ca-agenda"].forEach(id => { if ($(id)) $(id).value = ""; });
          mensagemAcesso(`Acesso liberado: ${usuario.email} agora vê só os resultados de ${nome}.${extra}`);
          await carregarAcessoConsultores();
        } catch (error) {
          mensagemAcesso(`Não foi possível liberar: ${friendlyError(error)}`, "error");
        } finally {
          setLoading(botao, false);
        }
      });
      $("ca-lista")?.addEventListener("click", async e => {
        const ver = e.target.dataset?.caVer, remover = e.target.dataset?.caRemover;
        if (ver && typeof window.verComoConsultor === "function") { window.verComoConsultor(ver); return; }
        if (!remover || !window.confirm("Remover o acesso deste consultor? O login continua existindo, mas não verá mais nenhum dado.")) return;
        const { error } = await sb.from("consultor_acessos").delete().eq("user_id", remover);
        if (error) { mensagemAcesso(friendlyError(error), "error"); return; }
        mensagemAcesso("Acesso removido. Para apagar o login de vez, use a lista de usuários.");
        carregarAcessoConsultores();
      });
    }

    // ==================================================
    // PROJEÇÃO DE META — QUEM É SUPERINTENDÊNCIA E QUEM É O SR. FRANCISCO (admin)
    // ==================================================
    let papeisProjecaoIniciado = false;
    const NOME_PAPEL_PROJECAO = { coordenador: "Coordenador", captacao: "Coordenação Captação", superintendencia: "Superintendência", francisco: "Sr. Francisco (meta final)" };
    let papeisProjecao = [];

    function desenharUnidadesPapel(marcadas = []) {
      const lista = $("pj-papel-unidades");
      if (!lista) return;
      const set = new Set(marcadas);
      lista.innerHTML = [...listaSubsedesRelatorio(), "Central de Atendimento"].filter((u, i, a) => a.indexOf(u) === i).map(u => `<label><input type="checkbox" value="${escaparHTML(u)}" ${set.has(u) ? "checked" : ""}> ${escaparHTML(u)}</label>`).join("");
      $("pj-papel-unidades-wrap").hidden = $("pj-papel-tipo").value !== "coordenador";
    }

    async function carregarPapeisProjecao() {
      if (!$("pj-papeis-card") || !sb) return;
      const sel = $("pj-papel-usuario");
      if (sel) {
        const atual = sel.value;
        sel.replaceChildren(new Option("Escolha o login", ""));
        adminUsers.filter(u => u.role !== "consultor").sort((a, b) => String(a.email).localeCompare(String(b.email)))
          .forEach(u => sel.add(new Option(u.email, u.id)));
        sel.value = atual;
      }
      const msg = $("pj-papel-mensagem");
      const { data, error } = await sb.from("projecao_papeis").select("*");
      if (error) {
        if (msg) { msg.textContent = /does not exist|schema cache/i.test(error.message || "") ? "Rode o arquivo projecao.sql no Supabase para ativar a Projeção de meta." : friendlyError(error); msg.className = "message-error"; }
        return;
      }
      papeisProjecao = data || [];
      const emailDe = new Map(adminUsers.map(u => [u.id, u.email]));
      const ordem = { coordenador: 0, captacao: 1, superintendencia: 2, francisco: 3 };
      $("pj-papeis-lista").innerHTML = papeisProjecao.length ? [...papeisProjecao].sort((a, b) => ordem[a.papel] - ordem[b.papel]).map(p => `<tr><td>${escaparHTML(emailDe.get(p.user_id) || p.user_id)}</td>
          <td>${NOME_PAPEL_PROJECAO[p.papel] || p.papel}</td>
          <td>${p.papel === "coordenador" ? escaparHTML((p.unidades || []).join(", ") || "nenhuma marcada") : "Todas"}</td>
          <td><div class="ca-botoes"><button type="button" class="relatorio-secundario" data-pj-editar="${escaparHTML(p.user_id)}">Editar</button>
            <button type="button" class="relatorio-remover" data-pj-remover="${escaparHTML(p.user_id)}">Remover</button></div></td></tr>`).join("")
        : '<tr><td colspan="4">Ninguém cadastrado ainda.</td></tr>';
      if (!$("pj-papel-unidades").children.length) desenharUnidadesPapel();
    }

    function configurarPapeisProjecao() {
      if (papeisProjecaoIniciado || !$("pj-papeis-card")) return;
      papeisProjecaoIniciado = true;
      const msg = (t, tipo = "success") => { const m = $("pj-papel-mensagem"); if (m) { m.textContent = t; m.className = tipo === "error" ? "message-error" : "message-success"; } };
      $("pj-papel-salvar")?.addEventListener("click", async () => {
        const userId = $("pj-papel-usuario").value, papel = $("pj-papel-tipo").value;
        if (!userId) { msg("Escolha o login.", "error"); return; }
        const unidades = papel === "coordenador" ? [...$("pj-papel-unidades").querySelectorAll("input:checked")].map(i => i.value) : [];
        if (papel === "coordenador" && !unidades.length) { msg("Marque pelo menos uma unidade do coordenador.", "error"); return; }
        const { error } = await sb.from("projecao_papeis").upsert({ user_id: userId, papel, unidades }, { onConflict: "user_id" });
        if (error) {
          msg(/check constraint|unidades/i.test(error.message || "") ? "Falta rodar o projecao-v2.sql no Supabase para liberar coordenadores." : friendlyError(error), "error");
          return;
        }
        msg(`Salvo: ${adminUsers.find(u => u.id === userId)?.email || "usuário"} agora é ${NOME_PAPEL_PROJECAO[papel]}${unidades.length ? ` de ${unidades.join(", ")}` : ""}.`);
        desenharUnidadesPapel();
        carregarPapeisProjecao();
      });
      $("pj-papel-tipo")?.addEventListener("change", () => { $("pj-papel-unidades-wrap").hidden = $("pj-papel-tipo").value !== "coordenador"; });
      $("pj-papeis-lista")?.addEventListener("click", async e => {
        const editar = e.target.dataset?.pjEditar;
        if (editar) {
          const p = papeisProjecao.find(x => x.user_id === editar);
          if (!p) return;
          $("pj-papel-usuario").value = p.user_id;
          $("pj-papel-tipo").value = p.papel;
          desenharUnidadesPapel(p.unidades || []);
          $("pj-papeis-card").scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        const id = e.target.dataset?.pjRemover;
        if (!id || !window.confirm("Tirar este login da Projeção de meta?")) return;
        const { error } = await sb.from("projecao_papeis").delete().eq("user_id", id);
        if (error) { msg(friendlyError(error), "error"); return; }
        carregarPapeisProjecao();
      });
    }

    // ============================================================
    // ADMINISTRAÇÃO: pessoas do organograma (aba Contatos GERAR)
    // ============================================================
    let equipeAdmin = [], equipeAdminPronto = false, equipeFotoArquivo = null;
    const msgEquipe = (texto, tipo = "info") => { const m = $("eq-mensagem"); if (m) { m.textContent = texto; m.dataset.tipo = tipo; } };

    async function carregarEquipeAdmin() {
      const corpo = $("eq-lista");
      if (!corpo) return;
      const { data, error } = await sb.from("equipe_contatos").select("*").order("ordem").order("nome");
      if (error) {
        corpo.innerHTML = `<tr><td colspan="6">${/does not exist|schema cache|Could not find/i.test(error.message || "") ? "Falta rodar o contatos.sql no Supabase." : escaparHTML(friendlyError(error))}</td></tr>`;
        return;
      }
      equipeAdmin = data || [];
      const areas = [...new Set(equipeAdmin.map(r => r.area).filter(Boolean))];
      $("eq-areas").innerHTML = areas.map(a => `<option value="${escaparHTML(a)}">`).join("");
      corpo.innerHTML = equipeAdmin.map(r => `<tr class="${r.ativo ? "" : "eq-inativo"}">
        <td><span class="eq-mini" data-iniciais="${escaparHTML((r.nome || "?").split(" ").map(p => p[0]).slice(0, 2).join(""))}">${r.foto_url ? `<img src="${escaparHTML(r.foto_url)}" alt="" onerror="this.remove()">` : ""}</span></td>
        <td><strong>${escaparHTML(r.nome)}</strong>${r.lider ? ' <small class="eq-tag">coordena a área</small>' : ""}${r.ativo ? "" : ' <small class="eq-tag">oculto</small>'}<br><small>${escaparHTML(r.cargo || "")}</small></td>
        <td>${escaparHTML(r.area || "")}</td>
        <td>${escaparHTML(r.telefone || "")}<br><small>${escaparHTML(r.email || "")}</small></td>
        <td>${r.ordem}</td>
        <td class="eq-acoes"><button type="button" class="pj-secundario" data-eq-editar="${r.id}">Editar</button> <button type="button" class="pj-secundario eq-remover" data-eq-remover="${r.id}">Remover</button></td></tr>`).join("")
        || '<tr><td colspan="6">Ninguém cadastrado ainda.</td></tr>';
    }

    function limparEquipeForm() {
      ["eq-id", "eq-nome", "eq-cargo", "eq-area", "eq-area-descricao", "eq-telefone", "eq-email"].forEach(id => { $(id).value = ""; });
      $("eq-ordem").value = String((equipeAdmin.reduce((m, r) => Math.max(m, r.ordem || 0), 0) || 0) + 1);
      $("eq-email-setor").checked = false; $("eq-lider").checked = false; $("eq-ativo").checked = true;
      $("eq-foto").value = ""; equipeFotoArquivo = null; $("eq-foto-previa").innerHTML = ""; $("eq-foto-previa").dataset.url = "";
      $("eq-salvar").textContent = "Adicionar pessoa";
      $("eq-cancelar").hidden = true;
    }

    function editarEquipe(id) {
      const r = equipeAdmin.find(x => x.id === id);
      if (!r) return;
      $("eq-id").value = r.id; $("eq-nome").value = r.nome || ""; $("eq-cargo").value = r.cargo || ""; $("eq-area").value = r.area || "";
      $("eq-area-descricao").value = r.area_descricao || ""; $("eq-telefone").value = r.telefone || ""; $("eq-email").value = r.email || "";
      $("eq-ordem").value = r.ordem ?? 100; $("eq-email-setor").checked = !!r.email_setor; $("eq-lider").checked = !!r.lider; $("eq-ativo").checked = r.ativo !== false;
      $("eq-foto").value = ""; equipeFotoArquivo = null;
      $("eq-foto-previa").dataset.url = r.foto_url || "";
      $("eq-foto-previa").innerHTML = r.foto_url ? `<img src="${escaparHTML(r.foto_url)}" alt="">` : "";
      $("eq-salvar").textContent = "Salvar alterações";
      $("eq-cancelar").hidden = false;
      $("eq-nome").focus();
      $("equipe-card").scrollIntoView({ behavior: "smooth", block: "start" });
    }

    // Recorta a foto no centro (quadrada) e reduz para 400x400 — fica leve e redonda certinho no organograma.
    function prepararFoto(arquivo) {
      return new Promise((resolve, reject) => {
        const img = new Image(), url = URL.createObjectURL(arquivo);
        img.onload = () => {
          const lado = Math.min(img.width, img.height), c = document.createElement("canvas");
          c.width = c.height = 400;
          c.getContext("2d").drawImage(img, (img.width - lado) / 2, (img.height - lado) / 2, lado, lado, 0, 0, 400, 400);
          URL.revokeObjectURL(url);
          c.toBlob(b => b ? resolve(b) : reject(new Error("Não deu para ler a foto.")), "image/jpeg", 0.86);
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Esse arquivo não é uma imagem válida (use JPG ou PNG).")); };
        img.src = url;
      });
    }

    async function salvarEquipe() {
      const botao = $("eq-salvar"), id = Number($("eq-id").value) || null;
      const dados = {
        nome: $("eq-nome").value.trim(), cargo: $("eq-cargo").value.trim(), area: $("eq-area").value.trim(),
        area_descricao: $("eq-area-descricao").value.trim() || null, telefone: $("eq-telefone").value.trim() || null,
        email: $("eq-email").value.trim() || null, email_setor: $("eq-email-setor").checked, lider: $("eq-lider").checked,
        ativo: $("eq-ativo").checked, ordem: Number($("eq-ordem").value) || 100
      };
      if (!dados.nome) { msgEquipe("Digite o nome da pessoa.", "error"); return; }
      if (!dados.area) { msgEquipe("Digite a área (ex.: Captação, Relacionamento, Contratos).", "error"); return; }
      setLoading(botao, true, "Salvando…");
      try {
        if (equipeFotoArquivo) {
          const blob = await prepararFoto(equipeFotoArquivo);
          const caminho = `${Date.now()}-${normalize(dados.nome).replace(/[^a-z0-9]+/g, "-")}.jpg`;
          const up = await sb.storage.from("equipe-fotos").upload(caminho, blob, { contentType: "image/jpeg", upsert: true });
          if (up.error) throw up.error;
          dados.foto_url = sb.storage.from("equipe-fotos").getPublicUrl(caminho).data.publicUrl;
        } else if (!$("eq-foto-previa").dataset.url) {
          dados.foto_url = null;
        }
        const r = id ? await sb.from("equipe_contatos").update(dados).eq("id", id) : await sb.from("equipe_contatos").insert(dados);
        if (r.error) throw r.error;
        msgEquipe(id ? "Alterações salvas. Já aparecem na aba Contatos GERAR." : `${dados.nome} adicionado(a) ao organograma!`, "success");
        await carregarEquipeAdmin();
        limparEquipeForm();
        window.recarregarContatos?.();
      } catch (error) {
        msgEquipe(/does not exist|schema cache|Bucket not found/i.test(error?.message || "") ? "Falta rodar o contatos.sql no Supabase."
          : /row-level security|policy/i.test(error?.message || "") ? "Só o administrador pode alterar a equipe."
          : `Não foi possível salvar: ${friendlyError(error)}`, "error");
      } finally {
        setLoading(botao, false);
        $("eq-salvar").textContent = Number($("eq-id").value) ? "Salvar alterações" : "Adicionar pessoa";
      }
    }

    async function removerEquipe(id) {
      const r = equipeAdmin.find(x => x.id === id);
      if (!r || !window.confirm(`Tirar ${r.nome} do organograma?`)) return;
      const { error } = await sb.from("equipe_contatos").delete().eq("id", id);
      if (error) { msgEquipe(`Não foi possível remover: ${friendlyError(error)}`, "error"); return; }
      msgEquipe(`${r.nome} saiu do organograma.`, "success");
      await carregarEquipeAdmin();
      window.recarregarContatos?.();
    }

    function configurarEquipeAdmin() {
      if (equipeAdminPronto || !$("equipe-card")) return;
      equipeAdminPronto = true;
      $("eq-salvar").addEventListener("click", salvarEquipe);
      $("eq-cancelar").addEventListener("click", () => { limparEquipeForm(); msgEquipe(""); });
      $("eq-foto").addEventListener("change", e => {
        equipeFotoArquivo = e.target.files?.[0] || null;
        if (!equipeFotoArquivo) return;
        const url = URL.createObjectURL(equipeFotoArquivo);
        $("eq-foto-previa").innerHTML = `<img src="${url}" alt="">`;
        $("eq-foto-previa").dataset.url = url;
      });
      $("eq-foto-tirar").addEventListener("click", () => { $("eq-foto").value = ""; equipeFotoArquivo = null; $("eq-foto-previa").innerHTML = ""; $("eq-foto-previa").dataset.url = ""; });
      $("eq-lista").addEventListener("click", e => {
        const ed = e.target.closest("[data-eq-editar]"), rm = e.target.closest("[data-eq-remover]");
        if (ed) editarEquipe(Number(ed.dataset.eqEditar));
        if (rm) removerEquipe(Number(rm.dataset.eqRemover));
      });
    }

    // Abas da Administração (lembra a última aberta).
    const ADMIN_ABAS_AJUDA = {
      usuarios: "Crie logins e escolha o que cada um pode ver: dashboards, módulos e subsedes.",
      consultores: "Ligue os consultores aos nomes da Carteira e defina quem participa da Projeção de meta.",
      contatos: "Pessoas que aparecem na aba Contatos GERAR (a que os parceiros veem).",
      relatorios: "Baixe o relatório semanal em PDF, geral ou de um consultor.",
      dashboards: "Dashboards cadastrados no portal e o formulário para incluir ou atualizar."
    };
    function abrirAbaAdmin(aba) {
      if (!ADMIN_ABAS_AJUDA[aba]) aba = "usuarios";
      document.querySelectorAll("#admin-abas [data-admin-aba]").forEach(b => {
        const ativa = b.dataset.adminAba === aba;
        b.classList.toggle("ativo", ativa);
        b.setAttribute("aria-selected", ativa ? "true" : "false");
      });
      document.querySelectorAll("#admin-section .admin-card[data-aba]").forEach(c => { c.hidden = c.dataset.aba !== aba; });
      if ($("admin-aba-ajuda")) $("admin-aba-ajuda").textContent = ADMIN_ABAS_AJUDA[aba];
      try { localStorage.setItem("portal-admin-aba", aba); } catch (_) { /* sem armazenamento */ }
    }
    if ($("admin-abas")) {
      $("admin-abas").addEventListener("click", e => {
        const b = e.target.closest("[data-admin-aba]");
        if (b) abrirAbaAdmin(b.dataset.adminAba);
      });
      let inicial = "usuarios";
      try { inicial = localStorage.getItem("portal-admin-aba") || inicial; } catch (_) { /* sem armazenamento */ }
      abrirAbaAdmin(inicial);
    }

    window.abrirAbaAdmin = abrirAbaAdmin;

    // ============================================================
    // PARCEIROS (ex.: Leapy): "Meus jovens" + nome "Localidade GERAR"
    // Tabela parceiro_acessos (parceiros.sql). O parceiro só lê, pela RLS,
    // as linhas da Carteira com o identificador do grupo dele.
    // ============================================================
    let parceiroAtual = null, ehParceiro = false, pcDados = [], pcGraficos = {}, pcPronto = false, pcListaParceiros = [];
    async function detectarParceiro() {
      parceiroAtual = null; ehParceiro = false;
      if (!currentUser?.id || currentProfile?.role === "admin" || ehConsultor()) return;
      const [p, c] = await Promise.all([
        sb.from("parceiro_acessos").select("*").eq("user_id", currentUser.id).maybeSingle().then(r => r.data || null, () => null),
        sb.from("contatos_acessos").select("user_id").eq("user_id", currentUser.id).maybeSingle().then(r => !!r.data, () => false)
      ]);
      parceiroAtual = p;
      ehParceiro = !!p || c;
    }
    function aplicarNomesParceiro() {
      // Para parceiros, a Análise Geográfica EaD se chama "Localidade GERAR".
      const nome = ehParceiro ? "Localidade GERAR" : "Análise Geográfica EaD";
      if ($("ead-nav-texto")) $("ead-nav-texto").textContent = nome;
      if ($("ead-titulo")) $("ead-titulo").textContent = nome;
      if (typeof TUTORIAIS !== "undefined" && TUTORIAIS["ead-section"]) TUTORIAIS["ead-section"].titulo = nome;
    }
    async function configurarParceiro() {
      await detectarParceiro();
      aplicarNomesParceiro();
      const admin = currentProfile?.role === "admin";
      const ver = admin || !!parceiroAtual;
      configurarHomeParceiro();
      if ($("parceiro-section")) $("parceiro-section").hidden = !ver;
      if ($("parceiro-nav-link")) $("parceiro-nav-link").hidden = !ver;
      if (!ver) return;
      $("parceiro-nav-texto").textContent = admin ? "Jovens dos parceiros" : "Meus jovens";
      prepararParceiro();
      if (admin) {
        const { data } = await sb.from("parceiro_acessos").select("user_id, nome, identificadores").order("nome").then(r => r, () => ({ data: [] }));
        pcListaParceiros = data || [];
        $("pc-parceiro-wrap").hidden = false;
        $("pc-parceiro").replaceChildren(...(pcListaParceiros.length ? pcListaParceiros.map((x, i) => new Option(`${x.nome} (${(x.identificadores || []).join(", ")})`, String(i))) : [new Option("Nenhum parceiro cadastrado", "")]));
      }
      await carregarParceiro();
    }
    window.configurarParceiro = configurarParceiro;

    const pcChave = r => r.chave_origem || `${String(r.cnpj || "").replace(/\D/g, "")}|${normalize(r.aprendiz)}|${String(r.data_inicio || "").slice(0, 10)}`;
    const pcMes = v => { const m = String(v || "").match(/(\d{4})-(\d{2})/); return m ? `${m[1]}-${m[2]}` : ""; };
    const pcRotuloMes = ym => { if (!ym) return "—"; const [a, m] = ym.split("-"); return `${["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"][Number(m) - 1]}/${a.slice(2)}`; };
    const pcData = v => { const s = String(v || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split("-").reverse().join("/") : "—"; };
    const pcAtivo = r => r.ativo_no_mes === true || String(r.ativo_no_mes).toLowerCase() === "true";
    const pcCnpj = v => { const d = String(v || "").replace(/\D/g, ""); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : (v || "—"); };
    const pcMoeda = v => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
    const pcVarPct = (a, b) => !b ? "—" : `${a - b >= 0 ? "+" : ""}${(((a - b) / b) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
    const pcMsg = (t, tipo = "info") => { const m = $("pc-mensagem"); if (m) { m.textContent = t; m.dataset.tipo = tipo; } };

    // Mesmo critério do Supabase: o termo vale para todo identificador que o contém (palavra inteira).
    const pcNorm = v => normalize(v).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const pcCasa = (identificador, termos) => { const id = ` ${pcNorm(identificador)} `; return termos.some(t => t && id.includes(` ${t} `)); };
    function pcIdsAtivos() {
      if (currentProfile?.role !== "admin") return null; // parceiro: a RLS já filtra
      const p = pcListaParceiros[Number($("pc-parceiro")?.value)];
      return p ? (p.identificadores || []).map(pcNorm).filter(Boolean) : [];
    }
    function pcLinhas() {
      const ids = pcIdsAtivos();
      let linhas = ids ? pcDados.filter(r => pcCasa(r.identificador, ids)) : pcDados;
      const emp = $("pc-empresa")?.value;
      if (emp) linhas = linhas.filter(r => String(r.cnpj || "").replace(/\D/g, "") === emp);
      return linhas;
    }

    async function carregarParceiro() {
      pcMsg("Carregando os jovens do grupo…");
      try {
        const campos = "id,chave_origem,periodo_referencia,empresa,cnpj,identificador,cidade,aprendiz,data_inicio,data_fim,tipo_contrato,carga_horaria,ativo_no_mes,contribuicao_mensal";
        const admin = currentProfile?.role === "admin";
        const montar = () => {
          let q = sb.from("bi_carteira_consultores").select(campos).order("id", { ascending: true });
          if (admin) q = q.not("identificador", "is", null);
          return q;
        };
        pcDados = await lerEmParalelo(montar);
        pcMsg(pcDados.length ? "" : admin ? "Nenhuma linha da Carteira tem identificador ainda. Confira se a coluna “identificador” está sendo preenchida." : "Ainda não há jovens do seu grupo na base. Se achar que é um erro, fale com a GERAR.", pcDados.length ? "info" : "error");
        pcPreencherFiltros();
        pcRenderizar();
        atualizarHomeParceiro();
      } catch (error) {
        pcMsg(/identificador|does not exist|schema cache/i.test(error?.message || "") ? "Falta rodar o parceiros.sql no Supabase." : `Não foi possível carregar: ${friendlyError(error)}`, "error");
      }
    }

    function pcPreencherFiltros() {
      const ids = pcIdsAtivos();
      const base = ids ? pcDados.filter(r => pcCasa(r.identificador, ids)) : pcDados;
      const empresas = new Map();
      base.forEach(r => { const c = String(r.cnpj || "").replace(/\D/g, ""); if (c && !empresas.has(c)) empresas.set(c, r.empresa || pcCnpj(c)); });
      const selE = $("pc-empresa"), atualE = selE.value;
      selE.replaceChildren(new Option("Todas as empresas do grupo", ""), ...[...empresas].sort((a, b) => String(a[1]).localeCompare(String(b[1]), "pt-BR")).map(([c, n]) => new Option(`${n} · ${pcCnpj(c)}`, c)));
      if ([...empresas.keys()].includes(atualE)) selE.value = atualE;
      const meses = [...new Set(base.map(r => pcMes(r.periodo_referencia)).filter(Boolean))].sort().reverse();
      const selM = $("pc-mes"), atualM = selM.value;
      selM.replaceChildren(...meses.map(m => new Option(pcRotuloMes(m), m)));
      selM.value = meses.includes(atualM) ? atualM : (meses[0] || "");
    }

    function pcCalcular(linhas) {
      const meses = [...new Set(linhas.map(r => pcMes(r.periodo_referencia)).filter(Boolean))].sort();
      const contratos = new Map();
      linhas.forEach(r => { const k = pcChave(r); if (!contratos.has(k)) contratos.set(k, r); });
      const ativosPorMes = new Map(meses.map(m => [m, new Set()]));
      linhas.forEach(r => { if (pcAtivo(r)) ativosPorMes.get(pcMes(r.periodo_referencia))?.add(pcChave(r)); });
      const contaMes = campo => { const m = new Map(); contratos.forEach(r => { const x = pcMes(r[campo]); if (x) m.set(x, (m.get(x) || 0) + 1); }); return m; };
      // Faturamento do mês: soma da contribuição mensal dos contratos do mês (mesma regra da Carteira).
      const fatPorMes = new Map(meses.map(m => [m, 0])), vistosFat = new Set();
      linhas.forEach(r => { const m = pcMes(r.periodo_referencia), k = `${m}|${pcChave(r)}`; if (!m || vistosFat.has(k)) return; vistosFat.add(k); fatPorMes.set(m, (fatPorMes.get(m) || 0) + (Number(r.contribuicao_mensal) || 0)); });
      return { meses, contratos, ativosPorMes, entradas: contaMes("data_inicio"), saidas: contaMes("data_fim"), fatPorMes };
    }

    function pcRenderizar() {
      const linhas = pcLinhas(), mes = $("pc-mes")?.value || "";
      const c = pcCalcular(linhas);
      const idx = c.meses.indexOf(mes), anterior = idx > 0 ? c.meses[idx - 1] : "";
      const ativos = c.ativosPorMes.get(mes)?.size || 0, antes = anterior ? (c.ativosPorMes.get(anterior)?.size || 0) : null;
      const empresasAtivas = new Set(linhas.filter(r => pcMes(r.periodo_referencia) === mes && pcAtivo(r)).map(r => String(r.cnpj || "").replace(/\D/g, ""))).size;
      const nomeGrupo = currentProfile?.role === "admin" ? (pcListaParceiros[Number($("pc-parceiro")?.value)]?.nome || "") : (parceiroAtual?.nome || "");
      $("pc-titulo").textContent = nomeGrupo ? `Jovens ${nomeGrupo}` : "Meus jovens";
      const varTxt = antes == null ? "sem mês anterior" : `${ativos - antes >= 0 ? "+" : ""}${(ativos - antes).toLocaleString("pt-BR")} vs. ${pcRotuloMes(anterior)}`;
      const kpi = (rot, val, sub, cls = "") => `<article class="pc-kpi ${cls}"><span>${rot}</span><strong>${val}</strong><small>${sub}</small></article>`;
      $("pc-kpis").innerHTML =
        kpi("Jovens ativos", ativos.toLocaleString("pt-BR"), varTxt, antes != null && ativos < antes ? "cai" : antes != null && ativos > antes ? "sobe" : "") +
        kpi("Contratações no mês", (c.entradas.get(mes) || 0).toLocaleString("pt-BR"), `início de contrato em ${pcRotuloMes(mes)}`) +
        kpi("Encerramentos no mês", (c.saidas.get(mes) || 0).toLocaleString("pt-BR"), `fim de contrato em ${pcRotuloMes(mes)}`) +
        kpi("Faturamento no mês", pcMoeda(c.fatPorMes.get(mes) || 0), anterior ? `${pcVarPct(c.fatPorMes.get(mes) || 0, c.fatPorMes.get(anterior) || 0)} vs. ${pcRotuloMes(anterior)}` : "sem mês anterior",
          anterior && (c.fatPorMes.get(mes) || 0) < (c.fatPorMes.get(anterior) || 0) ? "cai" : anterior && (c.fatPorMes.get(mes) || 0) > (c.fatPorMes.get(anterior) || 0) ? "sobe" : "") +
        kpi("Empresas com jovens", empresasAtivas.toLocaleString("pt-BR"), "com jovem ativo no mês");
      // gráficos
      const ult = c.meses.slice(-12);
      const corGrupo = (currentProfile?.role === "admin" ? pcListaParceiros[Number($("pc-parceiro")?.value)]?.cor_primaria : parceiroAtual?.cor_primaria) || "#17365d";
      pcDesenharGraficos(ult, c, corGrupo, mes);
      // por empresa
      const porEmp = new Map();
      linhas.forEach(r => { const k = String(r.cnpj || "").replace(/\D/g, ""); if (!porEmp.has(k)) porEmp.set(k, { nome: r.empresa, cnpj: k, id: r.identificador, linhas: [] }); porEmp.get(k).linhas.push(r); });
      const emp = [...porEmp.values()].map(e => {
        const x = pcCalcular(e.linhas);
        const a = x.ativosPorMes.get(mes)?.size || 0, b = anterior ? (x.ativosPorMes.get(anterior)?.size || 0) : null;
        return { ...e, a, v: b == null ? null : a - b, ent: x.entradas.get(mes) || 0, sai: x.saidas.get(mes) || 0, fat: x.fatPorMes.get(mes) || 0 };
      }).sort((p, q) => q.a - p.a || String(p.nome).localeCompare(String(q.nome), "pt-BR"));
      $("pc-empresas-ref").textContent = `· ${pcRotuloMes(mes)}`;
      $("pc-empresas-corpo").innerHTML = emp.map(e => `<tr><td>${escaparHTML(e.nome || "—")}</td><td>${escaparHTML(pcCnpj(e.cnpj))}</td><td>${escaparHTML(e.id || "—")}</td><td>${e.a.toLocaleString("pt-BR")}</td><td class="${e.v > 0 ? "pc-sobe" : e.v < 0 ? "pc-cai" : ""}">${e.v == null ? "—" : (e.v > 0 ? "+" : "") + e.v}</td><td>${e.ent}</td><td>${e.sai}</td><td>${pcMoeda(e.fat)}</td></tr>`).join("") || '<tr><td colspan="8">Sem dados.</td></tr>';
      pcRenderizarJovens(linhas, mes);
      pcUltimo = { linhas, mes, emp, c };
      pcRenderizarVencendo();
    }
    let pcUltimo = null, pcVencDias = 90;
    // Contratos que terminam a partir de hoje (dos jovens ativos no último mês da base).
    const pcHoje = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
    const pcDataObj = v => { const m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; };
    function pcVencendo(linhas, dias = 90) {
      const meses = [...new Set(linhas.map(r => pcMes(r.periodo_referencia)).filter(Boolean))].sort();
      const ult = meses.at(-1), hoje = pcHoje(), vistos = new Set();
      return linhas.filter(r => pcMes(r.periodo_referencia) === ult && pcAtivo(r)).filter(r => { const k = pcChave(r); if (vistos.has(k)) return false; vistos.add(k); return true; })
        .map(r => { const f = pcDataObj(r.data_fim); return f ? { r, fim: f, faltam: Math.round((f - hoje) / 86400000) } : null; })
        .filter(x => x && x.faltam >= 0 && x.faltam <= dias).sort((a, b) => a.faltam - b.faltam);
    }
    function pcRenderizarVencendo() {
      const corpo = $("pc-venc-corpo");
      if (!corpo) return;
      const linhas = pcLinhas(), todos = pcVencendo(linhas, 90);
      const conta = d => todos.filter(x => x.faltam <= d).length;
      $("pc-venc-resumo").innerHTML = [30, 60, 90].map(d => `<button type="button" class="pc-venc-card ${d === pcVencDias ? "ativo" : ""}" data-venc="${d}"><strong>${conta(d)}</strong><span>em até ${d} dias</span></button>`).join("");
      document.querySelectorAll("#pc-vencendo [data-venc]").forEach(b => b.classList.toggle("ativo", Number(b.dataset.venc) === pcVencDias));
      const lista = todos.filter(x => x.faltam <= pcVencDias);
      corpo.innerHTML = lista.map(({ r, faltam }) => `<tr class="${faltam <= 30 ? "pc-urgente" : ""}"><td>${escaparHTML(r.aprendiz || "—")}</td><td>${escaparHTML(r.empresa || "—")}</td><td>${escaparHTML(r.cidade || "—")}</td><td>${pcData(r.data_fim)}</td><td>${faltam === 0 ? "hoje" : faltam === 1 ? "1 dia" : `${faltam} dias`}</td></tr>`).join("")
        || `<tr><td colspan="5">Nenhum contrato termina nos próximos ${pcVencDias} dias.</td></tr>`;
    }
    function pcRenderizarJovens(linhas = pcUltimo?.linhas || [], mes = $("pc-mes")?.value) {
      const busca = normalize($("pc-busca")?.value || "");
      const vistos = new Set();
      const atuais = linhas.filter(r => pcMes(r.periodo_referencia) === mes && pcAtivo(r)).filter(r => { const k = pcChave(r); if (vistos.has(k)) return false; vistos.add(k); return true; })
        .filter(r => !busca || [r.aprendiz, r.empresa, r.cidade].some(v => normalize(v).includes(busca)))
        .sort((a, b) => String(a.aprendiz || "").localeCompare(String(b.aprendiz || ""), "pt-BR"));
      $("pc-jovens-ref").textContent = `· ${atuais.length.toLocaleString("pt-BR")} em ${pcRotuloMes(mes)}`;
      $("pc-jovens-corpo").innerHTML = atuais.slice(0, 500).map(r => `<tr><td>${escaparHTML(r.aprendiz || "—")}</td><td>${escaparHTML(r.empresa || "—")}</td><td>${escaparHTML(r.cidade || "—")}</td><td>${pcData(r.data_inicio)}</td><td>${pcData(r.data_fim)}</td><td>${escaparHTML(r.tipo_contrato || "—")}</td><td>${escaparHTML(r.carga_horaria == null ? "—" : String(r.carga_horaria))}</td></tr>`).join("")
        + (atuais.length > 500 ? `<tr><td colspan="7">Mostrando 500 de ${atuais.length}. Use a busca ou o Excel.</td></tr>` : "")
        || '<tr><td colspan="7">Nenhum jovem em contrato neste mês.</td></tr>';
      return atuais;
    }
    // Gráficos de "Meus jovens" no visual novo: sem números na lateral, valores em cada ponto/barra,
    // cor principal = cor do parceiro, mês escolhido em destaque e o saldo (entradas − saídas) de cada mês.
    function pcDesenharGraficos(meses, c, cor, mesSel) {
      if (typeof Chart === "undefined") return;
      const fonte = "Manrope, 'Segoe UI', Arial, sans-serif", TINTA = "#17365d", VERDE = "#1f9d6b", LARANJA = "#e29a2d";
      const hex = (h, a) => { const m = String(h).replace("#", ""); const v = m.length === 3 ? m.split("").map(x => x + x).join("") : m; const n = parseInt(v, 16); return Number.isFinite(n) ? `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})` : `rgba(23,54,93,${a})`; };
      const rot = meses.map(pcRotuloMes), iSel = Math.max(0, meses.indexOf(mesSel));
      const dica = { backgroundColor: "#102744", padding: 10, cornerRadius: 8, titleFont: { family: fonte, weight: "800" }, bodyFont: { family: fonte } };
      const eixoX = { grid: { display: false }, border: { display: false }, ticks: { color: "#5b6b80", font: ctx => ({ family: fonte, size: 11.5, weight: ctx.index === iSel ? "900" : "700" }) } };
      const novo = (id, cfg) => { const cv = $(id); if (!cv) return; pcGraficos[id]?.destroy?.(); pcGraficos[id] = new Chart(cv, cfg); };
      const curto = v => v >= 1e6 ? `R$ ${(v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi` : v >= 1000 ? `R$ ${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : pcMoeda(v);
      const varPct = (a, b) => b > 0 ? (a / b - 1) * 100 : null;
      const gradV = (ctx, c1, c2) => { const a = ctx.chart.chartArea; if (!a) return c2; const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom); g.addColorStop(0, c1); g.addColorStop(1, c2); return g; };

      // 1) Jovens ativos: área com a cor do parceiro, valores em cada mês, mês escolhido maior
      const ativos = meses.map(m => c.ativosPorMes.get(m)?.size || 0);
      const minA = Math.min(...ativos), maxA = Math.max(...ativos);
      novo("pc-grafico-ativos", { type: "line",
        data: { labels: rot, datasets: [{ label: "Jovens ativos", data: ativos, borderColor: cor, borderWidth: 3, tension: .38, fill: true,
          backgroundColor: ctx => gradV(ctx, hex(cor, .30), hex(cor, .02)),
          pointRadius: ativos.map((_, i) => i === iSel ? 7 : 4), pointHoverRadius: 8, pointBackgroundColor: ativos.map((_, i) => i === iSel ? cor : "#fff"), pointBorderColor: cor, pointBorderWidth: 2.5 }] },
        options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 28, left: 14, right: 18 } },
          plugins: { legend: { display: false },
            datalabels: { display: true, align: "top", anchor: "end", offset: 6, clamp: true, color: TINTA,
              font: ctx => ({ family: fonte, weight: "800", size: ctx.dataIndex === iSel ? 13.5 : 11.5 }),
              formatter: (v, ctx) => { const ant = ativos[ctx.dataIndex - 1]; return ctx.dataIndex === iSel && ant != null ? [v.toLocaleString("pt-BR"), `${v - ant >= 0 ? "+" : ""}${v - ant}`] : v.toLocaleString("pt-BR"); } },
            tooltip: { ...dica, callbacks: { label: x => ` ${x.raw.toLocaleString("pt-BR")} jovens ativos`, afterLabel: x => { const ant = ativos[x.dataIndex - 1]; return ant != null ? ` ${x.raw - ant >= 0 ? "+" : ""}${x.raw - ant} vs. mês anterior` : ""; } } } },
          scales: { y: { display: false, suggestedMin: Math.max(0, minA - (maxA - minA || maxA * .2) * 1.2), suggestedMax: maxA + (maxA - minA || maxA * .1) * .5 }, x: eixoX } } });

      // 2) Contratações × encerramentos + saldo do mês em cima
      const ent = meses.map(m => c.entradas.get(m) || 0), sai = meses.map(m => c.saidas.get(m) || 0);
      const saldo = {
        id: "pcSaldo",
        afterDatasetsDraw(chart) {
          const { ctx } = chart, m0 = chart.getDatasetMeta(0), m1 = chart.getDatasetMeta(1), a = chart.chartArea;
          ctx.save(); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = `800 11px ${fonte}`;
          meses.forEach((_, i) => {
            const b0 = m0.data[i], b1 = m1.data[i]; if (!b0 || !b1) return;
            const d = ent[i] - sai[i], x = (b0.x + b1.x) / 2, y = a.top - 14, txt = `saldo ${d > 0 ? "+" : ""}${d}`;
            const w = ctx.measureText(txt).width + 14;
            ctx.fillStyle = d > 0 ? "#e3f5ec" : d < 0 ? "#fbe7e5" : "#eef2f8";
            ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x - w / 2, y - 10, w, 20, 10); else ctx.rect(x - w / 2, y - 10, w, 20); ctx.fill();
            ctx.fillStyle = d > 0 ? "#16835b" : d < 0 ? "#b42318" : "#6b7a8f"; ctx.fillText(txt, x, y + .5);
          });
          ctx.restore();
        }
      };
      novo("pc-grafico-mov", { type: "bar",
        data: { labels: rot, datasets: [
          { label: "Contratações", data: ent, backgroundColor: ctx => gradV(ctx, "#38c08a", VERDE), borderRadius: 8, borderSkipped: false, maxBarThickness: 46, categoryPercentage: .7, barPercentage: .9 },
          { label: "Encerramentos", data: sai, backgroundColor: ctx => gradV(ctx, "#f0b860", LARANJA), borderRadius: 8, borderSkipped: false, maxBarThickness: 46, categoryPercentage: .7, barPercentage: .9 }] },
        plugins: [saldo],
        options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 34 } },
          plugins: { legend: { position: "bottom", labels: { usePointStyle: true, pointStyle: "rectRounded", boxWidth: 12, padding: 16, color: TINTA, font: { family: fonte, weight: "700", size: 12 } } },
            datalabels: { display: ctx => ctx.dataset.data[ctx.dataIndex] > 0, anchor: "end", align: "end", offset: 2, color: ctx => ctx.datasetIndex ? "#b86e0b" : "#16835b", font: { family: fonte, weight: "800", size: 12 } },
            tooltip: { ...dica, callbacks: { afterBody: it => { const i = it[0].dataIndex, d = ent[i] - sai[i]; return `Saldo do mês: ${d > 0 ? "+" : ""}${d}`; } } } },
          scales: { y: { display: false, beginAtZero: true, grace: "14%" }, x: eixoX } } });

      // 3) Faturamento: barras na cor do parceiro, mês escolhido mais forte, valor + variação
      const fat = meses.map(m => Math.round(c.fatPorMes.get(m) || 0));
      novo("pc-grafico-fat", { type: "bar",
        data: { labels: rot, datasets: [{ label: "Faturamento", data: fat, borderRadius: 10, borderSkipped: false, maxBarThickness: 110,
          backgroundColor: ctx => ctx.dataIndex === iSel ? gradV(ctx, hex(cor, .95), hex(cor, .75)) : gradV(ctx, hex(cor, .45), hex(cor, .18)) }] },
        options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 40 } },
          plugins: { legend: { display: false },
            datalabels: { display: true, anchor: "end", align: "end", offset: 4, textAlign: "center",
              color: ctx => ctx.dataIndex === iSel ? TINTA : "#3d4b5e",
              font: ctx => ({ family: fonte, weight: "800", size: ctx.dataIndex === iSel ? 13.5 : 12 }),
              formatter: (v, ctx) => { const p = varPct(v, fat[ctx.dataIndex - 1]); return p == null ? curto(v) : [curto(v), `${p >= 0 ? "▲" : "▼"} ${Math.abs(p).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`]; } },
            tooltip: { ...dica, callbacks: { label: x => ` ${pcMoeda(x.raw)}`, afterLabel: x => { const p = varPct(x.raw, fat[x.dataIndex - 1]); return p == null ? "" : ` ${p >= 0 ? "+" : ""}${p.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% vs. mês anterior`; } } } },
          scales: { y: { display: false, beginAtZero: true, grace: "18%" }, x: eixoX } } });
    }
    function pcGrafico(id, cfg) {
      const canvas = $(id);
      if (!canvas || typeof Chart === "undefined") return;
      pcGraficos[id]?.destroy?.();
      pcGraficos[id] = new Chart(canvas, cfg);
    }
    function pcExportar() {
      if (!pcUltimo) return;
      const { linhas, mes, emp, c } = pcUltimo;
      const atuais = pcRenderizarJovens(linhas, mes);
      baixarExcel(`jovens-${normalize($("pc-titulo").textContent).replace(/[^a-z0-9]+/g, "-")}-${mes}.xlsx`, [
        { nome: "Evolução", titulo: `${$("pc-titulo").textContent} — evolução mês a mês`, colunas: [{ titulo: "Mês" }, { titulo: "Jovens ativos", tipo: "inteiro" }, { titulo: "Contratações", tipo: "inteiro" }, { titulo: "Encerramentos", tipo: "inteiro" }, { titulo: "Faturamento", tipo: "moeda" }],
          linhas: c.meses.map(m => [pcRotuloMes(m), c.ativosPorMes.get(m)?.size || 0, c.entradas.get(m) || 0, c.saidas.get(m) || 0, c.fatPorMes.get(m) || 0]) },
        { nome: "Por empresa", titulo: `Por empresa — ${pcRotuloMes(mes)}`, colunas: [{ titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Identificador" }, { titulo: "Ativos", tipo: "inteiro" }, { titulo: "Variação no mês", tipo: "inteiro" }, { titulo: "Contratações", tipo: "inteiro" }, { titulo: "Encerramentos", tipo: "inteiro" }, { titulo: "Faturamento", tipo: "moeda" }],
          linhas: emp.map(e => [e.nome, pcCnpj(e.cnpj), e.id, e.a, e.v, e.ent, e.sai, e.fat]) },
        { nome: "Contratos vencendo", titulo: "Contratos que terminam nos próximos 90 dias (a partir de hoje)", colunas: [{ titulo: "Jovem" }, { titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Cidade" }, { titulo: "Fim do contrato" }, { titulo: "Dias que faltam", tipo: "inteiro" }],
          linhas: pcVencendo(linhas, 90).map(({ r, faltam }) => [r.aprendiz, r.empresa, pcCnpj(r.cnpj), r.cidade, pcData(r.data_fim), faltam]) },
        { nome: "Jovens em contrato", titulo: `Jovens em contrato — ${pcRotuloMes(mes)}`, colunas: [{ titulo: "Jovem" }, { titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Cidade" }, { titulo: "Início" }, { titulo: "Fim do contrato" }, { titulo: "Tipo" }, { titulo: "Carga horária" }],
          linhas: atuais.map(r => [r.aprendiz, r.empresa, pcCnpj(r.cnpj), r.cidade, pcData(r.data_inicio), pcData(r.data_fim), r.tipo_contrato, r.carga_horaria]) }
      ]);
    }
    async function pcBaixarPdf() {
      const botao = $("pc-pdf"), corpo = { acao: "baixar_parceiro", mes: $("pc-mes")?.value || "" };
      if (currentProfile?.role === "admin") {
        const p = pcListaParceiros[Number($("pc-parceiro")?.value)];
        if (!p) { pcMsg("Escolha o parceiro.", "error"); return; }
        corpo.parceiro_user_id = p.user_id;
      }
      setLoading(botao, true, "Gerando PDF…");
      try {
        const { data, error } = await sb.functions.invoke("relatorio-semanal", { body: corpo });
        if (error || !data?.pdf_base64) throw new Error(await erroDaFuncao(error, data));
        const bytes = Uint8Array.from(atob(data.pdf_base64), c => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
        const a = document.createElement("a");
        a.href = url; a.download = data.nome || "relatorio-do-mes.pdf"; a.style.display = "none";
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        pcMsg("Relatório do mês baixado.", "info");
      } catch (error) {
        pcMsg(`Não foi possível gerar o PDF: ${error.message}`, "error");
      } finally { setLoading(botao, false); }
    }
    function prepararParceiro() {
      if (pcPronto) return;
      pcPronto = true;
      $("pc-empresa").addEventListener("change", pcRenderizar);
      $("pc-mes").addEventListener("change", pcRenderizar);
      $("pc-busca").addEventListener("input", () => pcRenderizarJovens());
      $("pc-exportar").addEventListener("click", pcExportar);
      $("pc-vencendo").addEventListener("click", e => { const b = e.target.closest("[data-venc]"); if (!b) return; pcVencDias = Number(b.dataset.venc); pcRenderizarVencendo(); });
      $("pc-pdf").addEventListener("click", pcBaixarPdf);
      $("pc-parceiro").addEventListener("change", () => { $("pc-empresa").value = ""; pcPreencherFiltros(); pcRenderizar(); });
    }

    // ---------- Tela de boas-vindas do parceiro
    function phAplicarVisual(alvo, dados, nome) {
      const c1 = dados?.cor_primaria || "#17365d", c2 = dados?.cor_secundaria || "#b0247a";
      alvo.banner.style.background = `linear-gradient(120deg, ${c1} 0%, ${c1} 55%, ${c2} 130%)`;
      alvo.banner.style.setProperty("--ph-destaque", c2);
      alvo.titulo.textContent = nome ? `Bem-vindo, ${nome}!` : "Bem-vindo!";
      alvo.msg.textContent = dados?.mensagem || "Aqui você acompanha os jovens do seu grupo, consulta as localidades da GERAR e fala com a nossa equipe.";
      alvo.logo.innerHTML = dados?.logo_url ? `<img src="${escaparHTML(dados.logo_url)}" alt="${escaparHTML(nome || "")}">` : `<span>${escaparHTML((nome || "P").slice(0, 2).toUpperCase())}</span>`;
    }
    function configurarHomeParceiro() {
      const home = $("parceiro-home");
      if (!home) return;
      const mostrar = ehParceiro && currentProfile?.role !== "admin";
      home.hidden = !mostrar;
      // Para o parceiro, a tela inicial dele substitui a de boas-vindas padrão.
      document.querySelectorAll(".welcome-banner, .summary-grid").forEach(x => { x.hidden = mostrar; });
      if (mostrar && $("inicio-resumo")) $("inicio-resumo").hidden = true;
      if (!mostrar) return;
      phAplicarVisual({ banner: $("ph-banner"), titulo: $("ph-titulo"), msg: $("ph-mensagem"), logo: $("ph-logo") }, parceiroAtual, parceiroAtual?.nome || "");
      const comJovens = !!parceiroAtual;
      $("ph-atalho-jovens").hidden = !comJovens;
      $("ph-atalho-fat").hidden = !comJovens;
      $("ph-atalho-local").hidden = $("ead-nav-link")?.hidden ?? false;
      $("ph-atalho-contatos").hidden = false;
      $("ph-sugestoes").hidden = !comJovens;
      if (comJovens && !$("ph-sug-enviar").dataset.pronto) {
        $("ph-sug-enviar").dataset.pronto = "1";
        $("ph-sug-enviar").addEventListener("click", enviarSugestao);
        carregarSugestoesParceiro();
      }
    }
    function atualizarHomeParceiro() {
      if ($("parceiro-home")?.hidden) return;
      const c = pcCalcular(pcDados), ult = c.meses.at(-1), ant = c.meses.at(-2);
      if (!ult) return;
      const a = c.ativosPorMes.get(ult)?.size || 0, b = ant ? (c.ativosPorMes.get(ant)?.size || 0) : null;
      $("ph-jovens-num").textContent = a.toLocaleString("pt-BR");
      $("ph-jovens-sub").textContent = `jovens ativos em ${pcRotuloMes(ult)}${b == null ? "" : ` · ${a - b >= 0 ? "+" : ""}${a - b} no mês`}`;
      $("ph-fat-num").textContent = pcMoeda(c.fatPorMes.get(ult) || 0);
      const venc = pcVencendo(pcDados, 90), v30 = venc.filter(x => x.faltam <= 30).length;
      $("ph-atalho-venc").hidden = false;
      $("ph-venc-num").textContent = venc.length.toLocaleString("pt-BR");
      $("ph-venc-sub").textContent = venc.length ? `nos próximos 90 dias${v30 ? ` · ${v30} em até 30 dias` : ""}` : "nenhum nos próximos 90 dias";
      $("ph-atalho-venc").classList.toggle("tem-alerta", v30 > 0);
      $("ph-fat-sub").textContent = `em ${pcRotuloMes(ult)}`;
    }
    const PH_STATUS = { "Recebida": "recebida", "Em análise": "analise", "Em desenvolvimento": "dev", "Concluída": "ok", "Não será feita": "nao" };
    async function carregarSugestoesParceiro() {
      const { data, error } = await sb.from("parceiro_sugestoes").select("*").eq("user_id", currentUser.id).order("criado_em", { ascending: false });
      const lista = $("ph-sug-lista");
      if (error) { lista.innerHTML = `<li class="muted">${/does not exist|schema cache/i.test(error.message || "") ? "Sugestões ainda não disponíveis." : escaparHTML(friendlyError(error))}</li>`; return; }
      lista.innerHTML = (data || []).map(x => `<li><div class="ph-sug-topo"><span class="ph-sug-status st-${PH_STATUS[x.status] || "recebida"}">${escaparHTML(x.status)}</span><small>${new Date(x.criado_em).toLocaleDateString("pt-BR")}</small></div>
        <p>${escaparHTML(x.texto)}</p>${x.resposta ? `<p class="ph-sug-resposta"><strong>Resposta da GERAR:</strong> ${escaparHTML(x.resposta)}</p>` : ""}</li>`).join("")
        || '<li class="muted">Nenhuma sugestão enviada ainda.</li>';
    }
    async function enviarSugestao() {
      const texto = $("ph-sug-texto").value.trim(), msg = $("ph-sug-msg"), botao = $("ph-sug-enviar");
      if (texto.length < 3) { msg.textContent = "Escreva a sua sugestão."; msg.dataset.tipo = "error"; return; }
      setLoading(botao, true, "Enviando…");
      try {
        const { error } = await sb.from("parceiro_sugestoes").insert({ texto });
        if (error) throw error;
        $("ph-sug-texto").value = "";
        msg.textContent = "Obrigado! Sua sugestão foi enviada para a equipe GERAR."; msg.dataset.tipo = "success";
        carregarSugestoesParceiro();
      } catch (error) {
        msg.textContent = `Não foi possível enviar: ${friendlyError(error)}`; msg.dataset.tipo = "error";
      } finally { setLoading(botao, false); }
    }

    // ---------- Registro de acessos (portal_acessos — acessos.sql)
    const ACESSO_TELAS = {
      "inicio": "Visão geral", "meus-resultados-section": "Meus resultados", "projecao-section": "Projeção de meta", "dashboards": "Meus dashboards",
      "vagas-aprendiz-section": "Vagas Aprendiz", "carteira-consultores-section": "Carteira dos Consultores", "substituicoes-section": "Substituições",
      "ead-section": "Análise Geográfica / Localidade GERAR", "parceiro-section": "Meus jovens", "contatos-section": "Contatos GERAR",
      "metas-aprendiz-section": "Metas do Aprendiz", "metas-estagio-section": "Metas Estágio", "admin-section": "Administração"
    };
    let acessoUltimo = {}, acessoTabelaOk = true;
    function registrarAcesso(tela) {
      if (!acessoTabelaOk || !currentUser?.id || !sb) return;
      // Cada tela conta no máximo uma vez a cada 10 minutos (evita registro repetido).
      const agora = Date.now(), chave = `${currentUser.id}|${tela}`;
      if (acessoUltimo[chave] && agora - acessoUltimo[chave] < 600000) return;
      acessoUltimo[chave] = agora;
      sb.from("portal_acessos").insert({ tela }).then(({ error }) => {
        if (error && /does not exist|schema cache/i.test(error.message || "")) acessoTabelaOk = false;
      }, () => {});
    }
    function configurarRegistroAcessos() {
      if (window.__acessosConfigurados) return;
      window.__acessosConfigurados = true;
      registrarAcesso("entrada");
      const porHash = () => { const id = (location.hash || "").slice(1); if (ACESSO_TELAS[id]) registrarAcesso(ACESSO_TELAS[id]); };
      window.addEventListener("hashchange", porHash);
      document.addEventListener("click", e => {
        const a = e.target.closest("a[href^='#']");
        const id = a ? a.getAttribute("href").slice(1) : "";
        if (ACESSO_TELAS[id]) registrarAcesso(ACESSO_TELAS[id]);
      });
    }
    window.registrarAcesso = registrarAcesso;

    async function carregarAcessosAdmin() {
      const corpo = $("ac-lista");
      if (!corpo) return;
      const dias = Number($("ac-dias").value) || 30, so = $("ac-quem").value === "parceiros";
      corpo.innerHTML = '<tr><td colspan="6">Carregando…</td></tr>';
      sb.rpc("portal_acessos_limpar").then(() => {}, () => {});
      const { data, error } = await sb.rpc("portal_resumo_acessos", { p_dias: dias });
      if (error) { corpo.innerHTML = `<tr><td colspan="6">${/does not exist|schema cache|Could not find/i.test(error.message || "") ? "Falta rodar o acessos.sql no Supabase." : escaparHTML(friendlyError(error))}</td></tr>`; return; }
      const email = id => adminUsers.find(u => u.id === id)?.email || "login removido";
      const lista = (Array.isArray(data) ? data : []).filter(x => !so || x.parceiro);
      const dt = v => { const d = new Date(v); return isNaN(d) ? "—" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); };
      const haQuanto = v => { const dd = Math.floor((Date.now() - new Date(v)) / 86400000); return dd <= 0 ? "hoje" : dd === 1 ? "ontem" : `há ${dd} dias`; };
      corpo.innerHTML = lista.map(x => `<tr><td>${escaparHTML(email(x.user_id))}</td><td>${x.parceiro ? `<strong>${escaparHTML(x.parceiro)}</strong>` : escaparHTML(x.papel || "—")}</td>
        <td>${dt(x.ultimo_acesso)} <small class="muted">${haQuanto(x.ultimo_acesso)}</small></td><td>${x.dias_com_acesso}</td><td>${x.entradas}</td>
        <td>${(x.telas || []).slice(0, 3).map(t => `<span class="ac-tela">${escaparHTML(t.tela)} · ${t.vezes}</span>`).join(" ") || "—"}</td></tr>`).join("")
        || `<tr><td colspan="6">${so ? "Nenhum parceiro entrou" : "Ninguém entrou"} no período.</td></tr>`;
      // Quem é parceiro e nunca entrou no período.
      if (so && paLista.length) {
        const nunca = paLista.filter(p => !lista.some(x => x.user_id === p.user_id));
        if (nunca.length) corpo.innerHTML += nunca.map(p => `<tr class="ac-nunca"><td>${escaparHTML(email(p.user_id))}</td><td><strong>${escaparHTML(p.nome)}</strong></td><td colspan="4">Não entrou nos últimos ${dias} dias</td></tr>`).join("");
      }
    }
    function configurarAcessosAdmin() {
      if (!$("acessos-card") || $("acessos-card").dataset.pronto) return;
      $("acessos-card").dataset.pronto = "1";
      ["ac-quem", "ac-dias"].forEach(id => $(id).addEventListener("change", carregarAcessosAdmin));
      $("ac-atualizar").addEventListener("click", carregarAcessosAdmin);
    }

    // ---------- Administração: sugestões dos parceiros
    let sugLista = [];
    async function carregarSugestoesAdmin() {
      const corpo = $("sug-lista");
      if (!corpo) return;
      const { data, error } = await sb.from("parceiro_sugestoes").select("*").order("criado_em", { ascending: false });
      if (error) { corpo.innerHTML = `<tr><td colspan="6">${/does not exist|schema cache/i.test(error.message || "") ? "Falta rodar o parceiros.sql no Supabase." : escaparHTML(friendlyError(error))}</td></tr>`; return; }
      sugLista = data || [];
      const novas = sugLista.filter(x => x.status === "Recebida").length;
      $("sug-badge").hidden = !novas; $("sug-badge").textContent = `${novas} nova(s)`;
      corpo.innerHTML = sugLista.map(x => `<tr data-sug="${x.id}">
        <td>${new Date(x.criado_em).toLocaleDateString("pt-BR")}</td><td><strong>${escaparHTML(x.parceiro || "—")}</strong></td><td class="sug-texto">${escaparHTML(x.texto)}</td>
        <td><select data-sug-status>${Object.keys(PH_STATUS).map(st => `<option ${st === x.status ? "selected" : ""}>${st}</option>`).join("")}</select></td>
        <td><textarea data-sug-resposta rows="2" placeholder="Resposta que o parceiro vai ver">${escaparHTML(x.resposta || "")}</textarea></td>
        <td><button type="button" class="pj-secundario" data-sug-salvar>Salvar</button></td></tr>`).join("")
        || '<tr><td colspan="6">Nenhuma sugestão ainda.</td></tr>';
    }
    function configurarSugestoesAdmin() {
      if (!$("sugestoes-card") || $("sugestoes-card").dataset.pronto) return;
      $("sugestoes-card").dataset.pronto = "1";
      $("sug-lista").addEventListener("click", async e => {
        const b = e.target.closest("[data-sug-salvar]");
        if (!b) return;
        const tr = b.closest("tr"), id = Number(tr.dataset.sug);
        const status = tr.querySelector("[data-sug-status]").value, resposta = tr.querySelector("[data-sug-resposta]").value.trim() || null;
        setLoading(b, true, "…");
        const { error } = await sb.from("parceiro_sugestoes").update({ status, resposta }).eq("id", id);
        setLoading(b, false);
        const m = $("sug-mensagem");
        m.textContent = error ? `Não foi possível salvar: ${friendlyError(error)}` : "Salvo. O parceiro já vê a situação e a resposta.";
        m.dataset.tipo = error ? "error" : "success";
        if (!error) carregarSugestoesAdmin();
      });
    }

    // ---------- Administração: cadastro de parceiros
    let paLista = [], paIdentificadores = [], paLogoArquivo = null, paLogoUrl = null;
    function paPreviaVisual() {
      if (!$("pa-previa-banner")) return;
      const logo = paLogoArquivo ? URL.createObjectURL(paLogoArquivo) : paLogoUrl;
      phAplicarVisual({ banner: $("pa-previa-banner"), titulo: $("pa-previa-titulo"), msg: $("pa-previa-msg"), logo: $("pa-previa-logo") },
        { cor_primaria: $("pa-cor1").value, cor_secundaria: $("pa-cor2").value, mensagem: $("pa-mensagem-boas").value.trim(), logo_url: logo }, $("pa-nome").value.trim());
    }
    function paLimparVisual() {
      $("pa-cor1").value = "#17365d"; $("pa-cor2").value = "#b0247a"; $("pa-mensagem-boas").value = ""; $("pa-logo").value = "";
      paLogoArquivo = null; paLogoUrl = null; paPreviaVisual();
    }
    // Reduz o logo para no máximo 480 px de largura (fundo transparente mantido).
    function paPrepararLogo(arquivo) {
      return new Promise((resolve, reject) => {
        const img = new Image(), url = URL.createObjectURL(arquivo);
        img.onload = () => {
          const k = Math.min(1, 480 / img.width), c = document.createElement("canvas");
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          c.toBlob(b => b ? resolve(b) : reject(new Error("Não deu para ler o logo.")), "image/png");
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Esse arquivo não é uma imagem válida (use PNG ou JPG).")); };
        img.src = url;
      });
    }
    // Mostra, enquanto digita, quais identificadores da Carteira o cadastro vai pegar.
    function paPrevia() {
      const alvo = $("pa-previa");
      if (!alvo) return;
      const termos = ($("pa-ids")?.value || "").split(",").map(pcNorm).filter(Boolean);
      if (!termos.length) { alvo.innerHTML = ""; return; }
      const pegos = paIdentificadores.filter(x => pcCasa(x.identificador, termos));
      const empresas = pegos.reduce((t, x) => t + (Number(x.empresas) || 0), 0);
      alvo.innerHTML = pegos.length
        ? `<strong>Vai incluir ${pegos.length} identificador(es) · ${empresas} empresa(s):</strong><span>${pegos.map(x => escaparHTML(x.identificador)).join("</span><span>")}</span>`
        : (() => {
            // Nada com a palavra inteira: mostra os parecidos (o termo no meio de outra palavra, ex.: "CAD2IPHAC").
            const junto = v => pcNorm(v).replace(/ /g, "");
            const parecidos = paIdentificadores.filter(x => termos.some(t => t && junto(x.identificador).includes(t.replace(/ /g, "")))).slice(0, 12);
            return parecidos.length
              ? `<strong>Nenhum identificador tem "${escaparHTML(termos.join(", "))}" como palavra separada. Parecidos (clique para usar):</strong>${parecidos.map(x => `<button type="button" class="pa-parecido" data-pa-usar="${escaparHTML(x.identificador)}">${escaparHTML(x.identificador)}</button>`).join("")}`
              : `<strong>Nenhum identificador da Carteira contém esse termo.</strong> <small>A busca olha só a coluna <b>identificador</b> da Carteira (${paIdentificadores.length} identificadores carregados). Se a empresa está na Carteira mas sem identificador, ou com outra grafia, ela não aparece aqui.</small>`;
          })();
      alvo.querySelectorAll("[data-pa-usar]").forEach(b => b.addEventListener("click", () => { $("pa-ids").value = b.dataset.paUsar; paPrevia(); }));
    }
    const paMsg = (t, tipo = "info") => { const m = $("pa-mensagem"); if (m) { m.textContent = t; m.dataset.tipo = tipo; } };
    async function carregarParceirosAdmin() {
      const corpo = $("pa-lista");
      if (!corpo) return;
      const sel = $("pa-usuario"), atual = sel.value;
      sel.replaceChildren(new Option("Escolha o login", ""), ...adminUsers.filter(u => u.role !== "admin").map(u => new Option(`${u.email} — ${u.role || "user"}`, u.id)));
      sel.value = atual;
      const [{ data, error }, ids] = await Promise.all([
        sb.from("parceiro_acessos").select("*").order("nome"),
        // O Supabase devolve no máximo 1000 linhas por vez: busca em páginas para não cortar a lista
        // (antes, identificadores do fim do alfabeto, como "IPHAC - TAHTO", ficavam de fora da prévia).
        (async () => {
          const todos = [];
          for (let ini = 0; ini < 50000; ini += 1000) {
            const r = await sb.rpc("portal_identificadores").range(ini, ini + 999);
            if (r.error || !Array.isArray(r.data)) break;
            todos.push(...r.data);
            if (r.data.length < 1000) break;
          }
          return todos;
        })().catch(() => [])
      ]);
      paIdentificadores = ids;
      $("pa-ids-lista").innerHTML = ids.map(x => `<option value="${escaparHTML(x.identificador)}">${escaparHTML(`${x.empresas} empresa(s)`)}</option>`).join("");
      paPrevia();
      if (error) { corpo.innerHTML = `<tr><td colspan="4">${/does not exist|schema cache/i.test(error.message || "") ? "Falta rodar o parceiros.sql no Supabase." : escaparHTML(friendlyError(error))}</td></tr>`; return; }
      paLista = data || [];
      const email = id => adminUsers.find(u => u.id === id)?.email || id;
      corpo.innerHTML = paLista.map(p => `<tr><td>${escaparHTML(email(p.user_id))}</td><td><span class="pa-cor" style="background:${escaparHTML(p.cor_primaria || "#17365d")}"></span><strong>${escaparHTML(p.nome)}</strong></td><td>${escaparHTML((p.identificadores || []).join(", "))}</td>
        <td class="eq-acoes"><button type="button" class="pj-secundario" data-pa-editar="${escaparHTML(p.user_id)}">Editar</button> <button type="button" class="pj-secundario eq-remover" data-pa-remover="${escaparHTML(p.user_id)}">Remover</button></td></tr>`).join("")
        || '<tr><td colspan="4">Nenhum parceiro cadastrado.</td></tr>';
    }
    function configurarParceirosAdmin() {
      if (!$("parceiros-card") || $("parceiros-card").dataset.pronto) return;
      $("parceiros-card").dataset.pronto = "1";
      $("pa-salvar").addEventListener("click", async () => {
        const user_id = $("pa-usuario").value, nome = $("pa-nome").value.trim();
        const identificadores = [...new Set($("pa-ids").value.split(",").map(x => x.trim()).filter(Boolean))];
        const visual = { cor_primaria: $("pa-cor1").value, cor_secundaria: $("pa-cor2").value, mensagem: $("pa-mensagem-boas").value.trim() || null };
        if (!user_id) return paMsg("Escolha o login do parceiro.", "error");
        if (!nome) return paMsg("Digite o nome do parceiro (ex.: Leapy).", "error");
        if (!identificadores.length) return paMsg("Digite pelo menos um identificador (ex.: LEAPY).", "error");
        const botao = $("pa-salvar");
        setLoading(botao, true, "Salvando…");
        try {
          let logo_url = paLogoUrl;
          if (paLogoArquivo) {
            const blob = await paPrepararLogo(paLogoArquivo);
            const caminho = `${user_id}-${Date.now()}.png`;
            const up = await sb.storage.from("parceiros-logos").upload(caminho, blob, { contentType: "image/png", upsert: true });
            if (up.error) throw up.error;
            logo_url = sb.storage.from("parceiros-logos").getPublicUrl(caminho).data.publicUrl;
          }
          const { error } = await sb.from("parceiro_acessos").upsert({ user_id, nome, identificadores, ...visual, logo_url, atualizado_em: new Date().toISOString() }, { onConflict: "user_id" });
          if (error) throw error;
          paMsg(`${nome} salvo. No próximo acesso, o login verá “Meus jovens” e “Localidade GERAR”.`, "success");
          paLimparVisual();
          $("pa-usuario").value = ""; $("pa-nome").value = ""; $("pa-ids").value = ""; paPrevia();
          await carregarParceirosAdmin();
        } catch (error) {
          paMsg(/does not exist|schema cache/i.test(error?.message || "") ? "Falta rodar o parceiros.sql no Supabase." : `Não foi possível salvar: ${friendlyError(error)}`, "error");
        } finally { setLoading(botao, false); }
      });
      $("pa-ids").addEventListener("input", paPrevia);
      ["pa-cor1", "pa-cor2", "pa-mensagem-boas", "pa-nome"].forEach(id => $(id).addEventListener("input", paPreviaVisual));
      $("pa-logo").addEventListener("change", e => { paLogoArquivo = e.target.files?.[0] || null; paPreviaVisual(); });
      $("pa-logo-tirar").addEventListener("click", () => { paLogoArquivo = null; paLogoUrl = null; $("pa-logo").value = ""; paPreviaVisual(); });
      paPreviaVisual();
      $("pa-lista").addEventListener("click", async e => {
        const ed = e.target.closest("[data-pa-editar]"), rm = e.target.closest("[data-pa-remover]");
        if (ed) { const p = paLista.find(x => x.user_id === ed.dataset.paEditar); if (!p) return; $("pa-usuario").value = p.user_id; $("pa-nome").value = p.nome; $("pa-ids").value = (p.identificadores || []).join(", "); paPrevia();
          $("pa-cor1").value = p.cor_primaria || "#17365d"; $("pa-cor2").value = p.cor_secundaria || "#b0247a"; $("pa-mensagem-boas").value = p.mensagem || ""; paLogoUrl = p.logo_url || null; paLogoArquivo = null; $("pa-logo").value = "";
          $("pa-visual").open = true; paPreviaVisual(); $("pa-nome").focus(); }
        if (rm) {
          const p = paLista.find(x => x.user_id === rm.dataset.paRemover);
          if (!p || !window.confirm(`Tirar o acesso de parceiro de ${p.nome}?`)) return;
          const { error } = await sb.from("parceiro_acessos").delete().eq("user_id", p.user_id);
          if (error) return paMsg(`Não foi possível remover: ${friendlyError(error)}`, "error");
          paMsg(`${p.nome} removido.`, "success");
          carregarParceirosAdmin();
        }
      });
    }


    // ============================================================
    // TUTORIAL GUIADO ("Como usar") — um passo a passo para cada aba.
    // Cada passo destaca uma parte da tela. Passos de partes que a pessoa
    // não vê (por perfil ou permissão) são pulados sozinhos.
    // ============================================================
    const TUTORIAIS = {
      inicio: { titulo: "Como usar o portal", passos: [
        { alvo: ".sidebar, .sidebar-nav, nav.sidebar", titulo: "Menu", texto: "Cada item do menu abre uma área do portal. Você só vê as áreas que foram liberadas para o seu login." },
        { alvo: "#busca-geral", titulo: "Busca geral", texto: "Digite o nome de uma empresa, CNPJ, jovem ou consultor e clique no resultado para ir direto à tela certa." },
        { alvo: "#inicio-cards", bloco: ".inicio-resumo", titulo: "Resumo do dia", texto: "Os números principais das áreas que você acessa. Clique num cartão ou num alerta para abrir a área." },
        { alvo: "[data-atualizado]", titulo: "Dados atualizados em", texto: "Mostra quando os dados foram atualizados pela última vez. Se parecer antigo, use o botão Atualizar da área." },
        { alvo: ".ajuda", titulo: "Ícone de ajuda", texto: "Passe o mouse (ou toque) no “?” para ver uma explicação rápida daquele número ou campo." },
        { alvo: "#trocar-senha-btn", titulo: "Trocar senha", texto: "Troque sua senha quando quiser. Por segurança, o portal sai sozinho depois de 30 minutos parado." }
      ] },
      "meus-resultados-section": { titulo: "Meus resultados", passos: [
        { alvo: "#mr-ver-como-wrap", titulo: "Ver como (administrador)", texto: "O administrador escolhe um consultor para ver a tela como ele vê e anotar reuniões e ligações no lugar dele." },
        { alvo: "#mr-mes", bloco: ".mr-filtros, .section-heading + div", titulo: "Mês e unidade", texto: "Escolha o mês e a unidade (ou todas). Os números da tela mudam juntos." },
        { alvo: "#mr-cards", titulo: "Seus números", texto: "Jovens ativos, faturamento e a sua participação no total da unidade (quanto do resultado da unidade é seu)." },
        { alvo: "#mr-grafico", bloco: "article", titulo: "Evolução", texto: "Como seus números andaram mês a mês." },
        { alvo: "#mr-subs-corpo", bloco: "article", titulo: "Substituições e vagas", texto: "Substituições e vagas das suas empresas, com a situação de cada uma." },
        { alvo: "#mr-reu-form", bloco: "#mr-reunioes-painel", titulo: "Anotar reunião", texto: "Coloque data, hora, empresa, contato e o andamento (agendada, realizada, proposta enviada…) e clique em Salvar. Para mudar depois, clique em Editar na lista. Dica: o que você agenda na Google Agenda entra aqui sozinho (selo Google Agenda)." },
        { alvo: "#mr-ativ-form", bloco: "#mr-atividades-painel", titulo: "Ligações da semana", texto: "Escolha a semana e informe quantas ligações fez. As reuniões da semana entram sozinhas, contadas das reuniões anotadas." },
        { alvo: "#mr-pdf", titulo: "PDF", texto: "Baixa um PDF com seus números, reuniões, ligações, substituições e vagas — pronto para enviar." }
      ] },
      "projecao-section": { titulo: "Projeção de meta", passos: [
        { alvo: "#pj-ciclo", titulo: "Quadrimestre", texto: "Escolha o período: 1º (jan–abr), 2º (mai–ago) ou 3º (set–dez). O portal abre no próximo quadrimestre." },
        { alvo: "#pj-unidade", titulo: "Unidade", texto: "Escolha a subsede. O coordenador vê só as unidades dele." },
        { alvo: "[data-pj-indicador]", bloco: ".pj-indicadores, [role=tablist]", titulo: "Indicador", texto: "Troque entre Aprendiz e Estágio: jovens, faturamento e ticket médio. O ticket médio (faturamento ÷ jovens) é calculado sozinho em cada coluna, mês a mês." },
        { alvo: "#pj-polos-digitar", bloco: "#pj-polos", titulo: "Matriz e polos", texto: "No Preencher rápido, marque os meses (ex.: só jan e fev) para aplicar o % ou a quantidade só neles. Troque a subsede aqui mesmo. Em \"Digitar a meta em\" escolha valor, % sobre o mês anterior ou quantidade a mais no mês. Embaixo de cada local aparecem as outras colunas que você pode ver, para comparar." },
        { alvo: "#pj-estado", titulo: "Estado e total", texto: "Filtre por estado (Paraná, Santa Catarina, EAD). Na Unidade, a opção ★ Todas as subsedes mostra o total consolidado (ou o total do estado escolhido)." },
        { alvo: "#pj-grafico", bloco: "article", titulo: "Gráfico", texto: "Linha cheia: o que foi realizado. À direita: a projeção do portal e as metas sugeridas por cada um." },
        { alvo: "#pj-polos", titulo: "Matriz e polos (Aprendiz)", texto: "Nas subsedes com polos, preencha a meta da matriz e de cada polo. A linha TOTAL soma tudo sozinha e vira a meta da subsede." },
        { alvo: "#pj-preencher", titulo: "Preencher rápido", texto: "Preencha os 4 meses de uma vez: crescer um % ao mês, uma quantidade ao mês, chegar num valor ou copiar a projeção do portal. Embaixo aparece a conversão (% ↔ jovens)." },
        { alvo: "#pj-corpo", bloco: "table", titulo: "Metas mês a mês", texto: "Você só digita na sua coluna; as outras aparecem só para ver. O % embaixo de cada valor é o crescimento sobre o mês anterior." },
        { alvo: "#pj-salvar", titulo: "Salvar", texto: "Clique em Salvar depois de preencher. Se sair sem salvar, o portal avisa." },
        { alvo: "#pj-obs-coordenador", bloco: "article", titulo: "Por que essa meta?", texto: "Cada um explica a sua sugestão. O Sr. Francisco usa essas justificativas para definir a meta final." },
        { alvo: "#pj-geral-corpo", bloco: "article", titulo: "Visão geral", texto: "Todas as unidades, com a situação de cada uma (falta coordenador, aguardando Sr. Francisco, definida). Clique numa linha para abrir." },
        { alvo: "#pj-exportar", titulo: "Excel", texto: "Baixa todas as metas e justificativas em Excel." }
      ] },
      dashboards: { titulo: "Meus dashboards", passos: [
        { alvo: "#dashboard-search", titulo: "Buscar", texto: "Digite parte do nome do dashboard." },
        { alvo: "#category-filter", titulo: "Categoria", texto: "Filtre por tema: metas, operação, localidades…" },
        { alvo: "#dashboard-grid", titulo: "Dashboards", texto: "Clique num cartão para abrir o dashboard. Você só vê os que foram liberados para você." }
      ] },
      "vagas-aprendiz-section": { titulo: "Controle de Vagas Aprendiz", passos: [
        { alvo: "#vagas-busca", bloco: ".filters, .filtros, .vagas-filtros", titulo: "Filtros", texto: "Busque e filtre por subsede, status, curso, empresa, solicitante e período. “Limpar” volta tudo." },
        { alvo: "#vagas-totalVagas", bloco: ".kpi-grid, .vagas-kpis, section > div", titulo: "Totais", texto: "Total de vagas, abertas, em andamento e unidades — sempre conforme os filtros." },
        { alvo: "#vagas-graficoStatus", bloco: "article", titulo: "Gráficos", texto: "Situação das vagas, por subsede, por mês, há quanto tempo estão abertas e os cursos com mais vagas." },
        { alvo: "#vagas-corpoTabela", bloco: "table", titulo: "Lista de vagas", texto: "Todas as vagas filtradas, uma por linha." },
        { alvo: "#vagas-btnExportar", titulo: "Excel", texto: "Baixa a lista filtrada em Excel." }
      ] },
      "carteira-consultores-section": { titulo: "Carteira dos Consultores", passos: [
        { alvo: "#cc-filtro-periodo", bloco: ".cc-filtros, .filters, .filtros", titulo: "Filtros", texto: "Período, consultor, subsede, cidade, status e empresa. O portal lembra os filtros da última vez." },
        { alvo: "#cc-kpi-total", bloco: ".cc-kpis, .kpi-grid", titulo: "Indicadores", texto: "Jovens, ativos, empresas, faturamento, ticket médio e crescimento no período escolhido." },
        { alvo: "#cc-metas-corpo", bloco: "article, .cc-metas-painel", titulo: "Metas", texto: "Quanto cada regional já atingiu da meta de jovens e de faturamento. O botão Excel baixa a tabela." },
        { alvo: "#cc-ranking-corpo", bloco: "article", titulo: "Ranking", texto: "Com \"Todas as subsedes\", o ranking é global: cada consultor comparado com o total de toda a GERAR. Escolhendo uma subsede, compara com o total daquela subsede." },
        { alvo: "#cc-atividades-corpo", bloco: "article", titulo: "Reuniões e ligações", texto: "O que cada consultor anotou de reuniões e ligações por semana." },
        { alvo: "#cc-grafico-meta-mensal", bloco: "article", titulo: "Evolução da meta", texto: "Realizado x meta mês a mês." },
        { alvo: "#cc-tabela-corpo", bloco: "table", titulo: "Contratos", texto: "Lista completa dos contratos filtrados. Use a busca e o botão Excel." }
      ] },
      "substituicoes-section": { titulo: "BI de Substituições", passos: [
        { alvo: "#sub-filtro-subsede", bloco: ".filters, .filtros, .sub-filtros", titulo: "Filtros", texto: "Subsede, angariador, ano, período de fechamento e situação." },
        { alvo: "#sub-total", bloco: ".kpi-grid, .sub-kpis", titulo: "Totais", texto: "Total, realizadas, pendentes e atrasadas." },
        { alvo: "#sub-grafico-mensal", bloco: "article", titulo: "Gráficos", texto: "Por mês, por subsede, por motivo e por situação." },
        { alvo: "#sub-tabela-corpo", bloco: "table", titulo: "Lista", texto: "Cada substituição com a situação. O botão Excel baixa a lista filtrada." }
      ] },
      "ead-section": { titulo: "Análise Geográfica EaD", passos: [
        { alvo: "#ead-filtro-fonte", titulo: "Visualização do mapa", texto: "EaD: mostra os municípios, o potencial de cota e a distância até a GERAR. Presencial: mostra as unidades presenciais e os cursos aprovados em cada uma." },
        { alvo: "#ead-filtro-municipio", titulo: "Consultar um município", texto: "Digite o nome do município (ex.: Maringá). O mapa vai até ele e o painel de detalhes abre sozinho, logo abaixo do mapa." },
        { alvo: "#ead-filtro-curso-presencial", titulo: "Pesquisar curso presencial", texto: "Digite o curso (ex.: “Aux”, “Comércio”). Aparecem todas as unidades onde ele está aprovado; “Consultar” abre direto aquele curso na unidade. Também aceita unidade, município, CBO ou número de protocolo." },
        { alvo: "#ead-filtro-distancia", bloco: ".ead-filtros", titulo: "Distância e potencial", texto: "Filtre os municípios até 70 km ou acima de 70 km da unidade mais próxima, e pela classificação do potencial de cota." },
        { alvo: ".ead-kpis", titulo: "Resumo", texto: "Quantos municípios atendem aos filtros, quantos estão até 70 km, acima de 70 km e o potencial." },
        { alvo: "#ead-mapa-canvas", titulo: "Mapa", texto: "Cada ponto é um município ou uma unidade. Clique num ponto para ver o resumo e use “Consultar” para abrir os detalhes. Use a roda do mouse (ou os botões + e −) para aproximar." },
        { alvo: "#ead-mapa-detalhes", titulo: "Painel de detalhes", texto: "Aqui aparece tudo o que você consulta: o município, os cursos, as unidades da subsede e os protocolos. Dica: abra um município e clique de novo em “Como usar esta tela” para ver a explicação de cada parte do painel." },
        // Partes do painel (aparecem quando há uma consulta aberta)
        { alvo: () => document.querySelector("#ead-mapa-detalhes .ead-detalhe-grade"), titulo: "Dados do município", texto: "Potencial de cota (quantos jovens a cota permite), ponto mais próximo (a unidade GERAR mais perto), tipo do ponto, subsede responsável, distância registrada (em linha reta), classificação da distância (até 70 km = avaliação normal) e do potencial." },
        { alvo: "#ead-mapa-limpar-selecao", titulo: "Ver mapa geral", texto: "Fecha a consulta e volta a mostrar o mapa completo." },
        { alvo: () => eadBlocoPorTitulo("Cursos validados"), titulo: "Cursos validados (EaD)", texto: "Cursos EaD validados para este município, com CBO, protocolo e validade. Use “↓ Baixar PDF” para abrir o protocolo. “PDF ainda não cadastrado” quer dizer que o documento ainda não foi enviado." },
        { alvo: () => eadBlocoPorTitulo("Protocolos"), titulo: "Protocolos", texto: "Protocolos registrados para o município, quando houver." },
        { alvo: () => eadBlocoPorTitulo("Municípios próximos"), titulo: "Municípios próximos com cursos validados", texto: "Municípios num raio de 50 km (em linha reta) que já têm cursos EaD validados, do mais perto para o mais longe. “Consultar” abre aquele município." },
        { alvo: () => eadBlocoPorTitulo("Municípios vinculados"), titulo: "Unidades da subsede", texto: "As unidades presenciais da subsede responsável (sem limite de distância), com a quantidade de cursos aprovados e o endereço. Clique em “Consultar” para ver os cursos aprovados da unidade." },
        { alvo: () => eadBlocoPorTitulo("Resultados da consulta presencial"), titulo: "Resultado da pesquisa de curso", texto: "Cada cartão é uma unidade onde o curso está aprovado, com a subsede e o endereço. “Consultar” abre o curso naquela unidade." },
        { alvo: () => { const e = document.querySelector("#ead-mapa-detalhes .ead-presencial-detalhe-topo"); return e && !e.closest(".ead-presencial-busca-resultados") ? e : null; }, titulo: "Cursos da unidade", texto: "Mostra quantos cursos estão aprovados na unidade. “← Voltar à pesquisa” volta para a lista anterior." },
        { alvo: "#ead-mapa-detalhes .ead-origem-filtro", titulo: "CNPJ da aprovação", texto: "Filtre os cursos aprovados no CNPJ próprio da unidade ou no CNPJ da sede da subsede." },
        { alvo: "#ead-mapa-detalhes .ead-presencial-curso", titulo: "Cada curso aprovado", texto: "Selo “Aprovado no CNPJ próprio da unidade” ou “no CNPJ da sede”, CNPJ da aprovação, CBO, protocolo, data de aprovação, validade, situação da unidade e endereço." },
        { alvo: "#ead-mapa-detalhes .ead-presencial-disponibilidade", titulo: "Disponibilidade de turma", texto: "“Turma aberta”: já existe turma do curso nesta unidade. “Não tem turma aberta”: é preciso captar 15 jovens para abrir uma turma." },
        { alvo: "#ead-mapa-detalhes .ead-presencial-protocolo-link", titulo: "Baixar o protocolo", texto: "“↓ Baixar protocolo” abre o PDF numa nova aba. Se o navegador bloquear, permita pop-ups para o portal. Se aparecer “PDF ainda não cadastrado”, fale com a GERAR (Contatos GERAR)." },
        { alvo: "#ead-tabela-corpo", bloco: ".ead-tabela", titulo: "Tabela por município", texto: "Todos os municípios dos filtros, com potencial, ponto mais próximo, subsede, distância e classificações. Use Anterior/Próxima para trocar de página." },
        { alvo: ".ead-aviso", titulo: "Atenção", texto: "A distância e o potencial são um apoio: não significam aprovação automática para atendimento EaD." }
      ] },
      "parceiro-section": { titulo: "Meus jovens", passos: [
        { alvo: "#pc-parceiro-wrap", titulo: "Ver como parceiro (administrador)", texto: "O administrador escolhe o parceiro para ver a tela exatamente como ele vê." },
        { alvo: "#pc-empresa", titulo: "Empresa", texto: "Veja todas as empresas do grupo juntas ou escolha uma." },
        { alvo: "#pc-mes", titulo: "Mês", texto: "Escolha o mês. Os números, a tabela por empresa e a lista de jovens mudam juntos." },
        { alvo: "#pc-kpis", titulo: "Resumo do mês", texto: "Jovens ativos (e a variação sobre o mês anterior), contratações (início de contrato), encerramentos (fim de contrato), faturamento do mês e quantas empresas têm jovens." },
        { alvo: "#pc-grafico-ativos", bloco: ".pc-painel", titulo: "Evolução", texto: "Quantos jovens estavam ativos em cada mês." },
        { alvo: "#pc-grafico-mov", bloco: ".pc-painel", titulo: "Entradas e saídas", texto: "Em verde, as contratações; em laranja, os encerramentos de contrato em cada mês." },
        { alvo: "#pc-grafico-fat", bloco: ".pc-painel", titulo: "Faturamento", texto: "Quanto o grupo pagou em cada mês (soma das contribuições mensais dos contratos)." },
        { alvo: "#pc-vencendo", titulo: "Contratos vencendo", texto: "Jovens cujo contrato termina nos próximos 30, 60 ou 90 dias, a partir de hoje. Os de até 30 dias ficam destacados. Bom para planejar a reposição." },
        { alvo: "#pc-pdf", titulo: "Relatório do mês (PDF)", texto: "Baixa um PDF com o resumo do mês, a evolução, o faturamento, as empresas e os contratos vencendo, com o visual do seu grupo." },
        { alvo: "#pc-empresas-corpo", bloco: ".pc-painel", titulo: "Por empresa", texto: "Cada empresa do grupo com os jovens ativos, a variação, as contratações e os encerramentos do mês." },
        { alvo: "#pc-jovens-corpo", bloco: ".pc-painel", titulo: "Jovens em contrato", texto: "Quem está em contrato no mês, com empresa, cidade, início e fim do contrato. Use a busca para achar alguém." },
        { alvo: "#pc-exportar", titulo: "Excel", texto: "Baixa a evolução, a tabela por empresa e a lista de jovens em Excel." }
      ] },
      "contatos-section": { titulo: "Contatos GERAR", passos: [
        { alvo: "#ct-organograma", titulo: "Organograma", texto: "As pessoas da GERAR separadas por área. Quem coordena a área aparece em cima." },
        { alvo: ".ct-pessoa", titulo: "Ver contato", texto: "Clique na pessoa para ver telefone e e-mail e falar por WhatsApp, ligar ou mandar e-mail com um clique." }
      ] },
      "metas-aprendiz-section": { titulo: "Metas do Aprendiz", passos: [
        { alvo: "#metas-tipo", bloco: ".filters, .filtros, .metas-filtros", titulo: "Filtros", texto: "Escolha Matriz ou Polos, o mês, o estado (Paraná, Santa Catarina, EAD), a subsede e a unidade. Com \"Todas as subsedes\" você vê o total consolidado." },
        { alvo: "#metas-ticket-mensal-corpo", bloco: "article", titulo: "Ticket médio mês a mês", texto: "Faturamento dividido pelos jovens, nos últimos 12 meses. Na primeira linha, o total dos filtros escolhidos; embaixo, cada subsede (ou polo)." },
        { alvo: "#metas-faturado", bloco: ".kpi-grid, .metas-kpis", titulo: "Meta x realizado", texto: "Faturamento e jovens com a barra de quanto da meta já foi atingido, empresas e ticket médio." },
        { alvo: "#metas-grafico-faturamento", bloco: "article", titulo: "Gráficos", texto: "Evolução do faturamento e dos jovens em relação à meta." },
        { alvo: "#metas-ranking-faturamento", bloco: "article", titulo: "Ranking", texto: "Comparação entre as unidades. O botão Excel baixa os dados." }
      ] },
      "metas-estagio-section": { titulo: "Metas Estágio", passos: [
        { alvo: "#estagio-mes", bloco: ".filters, .filtros", titulo: "Filtros", texto: "Escolha o mês e a unidade." },
        { alvo: "#estagio-faturado", bloco: ".kpi-grid", titulo: "Meta x realizado", texto: "Faturamento e estagiários em relação à meta." },
        { alvo: "#estagio-grafico-faturamento", bloco: "article", titulo: "Gráficos", texto: "Evolução de faturamento, estagiários e ticket médio." },
        { alvo: "#estagio-tabela-corpo", bloco: "table", titulo: "Tabela", texto: "Resultado de cada unidade. O botão Excel baixa a tabela." }
      ] },
      "admin-section": { titulo: "Administração", passos: [
        { alvo: "#admin-abas", titulo: "Abas", texto: "A Administração é dividida em abas. Vamos passar por cada uma." },
        { acao: () => window.abrirAbaAdmin?.("usuarios"), alvo: "#usuario-novo-card", titulo: "Cadastrar usuário", texto: "Crie o login com e-mail, senha inicial e perfil: Usuário comum, Supervisor (coordenadores e parceiros) ou Administrador." },
        { acao: () => window.abrirAbaAdmin?.("usuarios"), alvo: "#permissoes-card", titulo: "Permissões", texto: "Escolha o login e marque os dashboards, os módulos e as subsedes que ele pode ver. Parceiro: marque “Análise Geográfica EaD” e “Contatos GERAR”. Depois clique em Salvar permissões." },
        { acao: () => window.abrirAbaAdmin?.("consultores"), alvo: "#consultores-acesso-card", titulo: "Acesso dos consultores", texto: "Ligue o login do consultor ao nome dele na Carteira. Ele passa a ver só os números dele em “Meus resultados”. “Ver como” mostra a tela dele." },
        { acao: () => window.abrirAbaAdmin?.("consultores"), alvo: "#pj-papeis-card", titulo: "Quem participa da Projeção", texto: "Cadastre coordenadores (com as unidades deles), a superintendência e o Sr. Francisco." },
        { acao: () => window.abrirAbaAdmin?.("contatos"), alvo: "#equipe-card", titulo: "Contatos GERAR", texto: "Adicione, edite ou tire pessoas do organograma, com foto. Aparece na hora para os parceiros." },
        { acao: () => window.abrirAbaAdmin?.("relatorios"), alvo: "#relatorio-card", titulo: "Relatórios", texto: "Baixe o PDF semanal de uma subsede (ou de todas) ou o PDF de um consultor." },
        { acao: () => window.abrirAbaAdmin?.("dashboards"), alvo: "#admin-dashboard-list", bloco: ".admin-card", titulo: "Dashboards", texto: "Veja e cadastre os dashboards do portal. Para atualizar um, use o mesmo identificador." }
      ] }
    };

    function eadBlocoPorTitulo(texto) {
      const h = [...document.querySelectorAll("#ead-mapa-detalhes h4")].find(x => x.textContent.includes(texto));
      return h ? (h.closest("section") || h.parentElement) : null;
    }
    const tour = { passos: [], i: 0, ativo: false, titulo: "" };
    function elementoDoPasso(p) {
      if (p.acao) { try { p.acao(); } catch (_) { /* segue */ } }
      const el = typeof p.alvo === "function" ? p.alvo() : document.querySelector(p.alvo);
      if (!el) return null;
      const alvo = (p.bloco && el.closest(p.bloco)) || el;
      const r = alvo.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !alvo.closest("[hidden]") ? alvo : null;
    }
    function montarTourDom() {
      if ($("tour-camada")) return;
      document.body.insertAdjacentHTML("beforeend", `
        <div class="tour-camada" id="tour-camada" hidden>
          <div class="tour-foco" id="tour-foco"></div>
          <div class="tour-caixa" id="tour-caixa" role="dialog" aria-live="polite">
            <small id="tour-contador"></small>
            <h4 id="tour-titulo"></h4>
            <p id="tour-texto"></p>
            <div class="tour-botoes">
              <button type="button" class="tour-sair" id="tour-sair">Sair</button>
              <span></span>
              <button type="button" class="tour-voltar" id="tour-voltar">Voltar</button>
              <button type="button" class="tour-proximo" id="tour-proximo">Próximo</button>
            </div>
          </div>
        </div>`);
      $("tour-sair").addEventListener("click", fecharTour);
      $("tour-voltar").addEventListener("click", () => irPasso(tour.i - 1, -1));
      $("tour-proximo").addEventListener("click", () => tour.i >= tour.passos.length - 1 ? fecharTour() : irPasso(tour.i + 1, 1));
      $("tour-camada").addEventListener("click", e => { if (e.target.id === "tour-camada") fecharTour(); });
      document.addEventListener("keydown", e => {
        if (!tour.ativo) return;
        if (e.key === "Escape") fecharTour();
        if (e.key === "ArrowRight") $("tour-proximo").click();
        if (e.key === "ArrowLeft" && tour.i > 0) $("tour-voltar").click();
      });
      const reposicionar = () => { if (tour.ativo) posicionarTour(); };
      window.addEventListener("resize", reposicionar);
      window.addEventListener("scroll", reposicionar, true);
    }
    function posicionarTour() {
      const p = tour.passos[tour.i], el = p && elementoDoPasso({ ...p, acao: null });
      if (!el) return;
      const r = el.getBoundingClientRect(), m = 6, foco = $("tour-foco"), caixa = $("tour-caixa");
      Object.assign(foco.style, { top: `${r.top - m}px`, left: `${r.left - m}px`, width: `${r.width + m * 2}px`, height: `${r.height + m * 2}px` });
      const cw = Math.min(360, window.innerWidth - 24), ch = caixa.offsetHeight || 180;
      let top = r.bottom + 14;
      if (top + ch > window.innerHeight - 12) top = r.top - ch - 14;
      if (top < 12) top = Math.max(12, Math.min(window.innerHeight - ch - 12, r.top + 12));
      let left = Math.min(Math.max(12, r.left), window.innerWidth - cw - 12);
      Object.assign(caixa.style, { top: `${top}px`, left: `${left}px`, width: `${cw}px` });
    }
    function irPasso(n, direcao = 1) {
      // Pula passos de partes que esta pessoa não vê.
      while (n >= 0 && n < tour.passos.length && !elementoDoPasso(tour.passos[n])) n += direcao;
      if (n < 0 || n >= tour.passos.length) { if (direcao > 0) fecharTour(); return; }
      tour.i = n;
      const p = tour.passos[n], el = elementoDoPasso(p);
      $("tour-contador").textContent = `${tour.titulo} · passo ${n + 1} de ${tour.passos.length}`;
      $("tour-titulo").textContent = p.titulo;
      $("tour-texto").textContent = p.texto;
      $("tour-voltar").disabled = n === 0;
      $("tour-proximo").textContent = n >= tour.passos.length - 1 ? "Concluir" : "Próximo";
      const r = el.getBoundingClientRect();
      if (r.top < 80 || r.bottom > window.innerHeight - 40) el.scrollIntoView({ behavior: "instant", block: r.height > window.innerHeight * 0.6 ? "start" : "center" });
      requestAnimationFrame(() => requestAnimationFrame(posicionarTour));
    }
    function abrirTour(chave) {
      const t = TUTORIAIS[chave];
      if (!t) return;
      montarTourDom();
      // Só os passos que esta pessoa vê, para o contador ficar certo.
      tour.passos = t.passos.filter(p => elementoDoPasso(p));
      if (chave === "admin-section") window.abrirAbaAdmin?.("usuarios");
      tour.titulo = t.titulo;
      if (!tour.passos.length) return;
      tour.ativo = true;
      $("tour-camada").hidden = false;
      document.body.classList.add("tour-aberto");
      irPasso(0, 1);
    }
    function fecharTour() {
      tour.ativo = false;
      if ($("tour-camada")) $("tour-camada").hidden = true;
      document.body.classList.remove("tour-aberto");
    }
    window.abrirTour = abrirTour;

    function colocarBotoesComoUsar() {
      Object.keys(TUTORIAIS).forEach(chave => {
        const sec = chave === "inicio" ? document.querySelector(".welcome-copy") : $(chave);
        if (!sec || sec.querySelector(".como-usar")) return;
        const lugar = chave === "inicio" ? sec : sec.querySelector(".section-heading > div") || sec.querySelector(".section-heading") || sec;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "como-usar";
        b.innerHTML = `<span aria-hidden="true">▶</span> ${chave === "inicio" ? "Como usar o portal" : "Como usar esta tela"}`;
        b.addEventListener("click", () => abrirTour(chave));
        lugar.appendChild(b);
      });
    }
    colocarBotoesComoUsar();

    async function carregarAdministracao() {
      configurarEquipeAdmin();
      carregarEquipeAdmin().then(() => { if (!$("eq-id").value) limparEquipeForm(); });
      configurarRelatorio();
      carregarRelatorio();
      configurarAcessoConsultores();
      configurarPapeisProjecao();
      try {
        const result = await adminCall("list_users");
        adminUsers = result.users || [];
        carregarAcessoConsultores();
        carregarPapeisProjecao();
        configurarParceirosAdmin();
        carregarParceirosAdmin().catch(() => {});
        configurarSugestoesAdmin();
        carregarSugestoesAdmin().catch(() => {});
        configurarAcessosAdmin();
        carregarParceirosAdmin().catch(() => {}).finally(() => carregarAcessosAdmin().catch(() => {}));
        preencherListaUsuarios();
        renderizarDashboardsAdministrativos();
      } catch (error) {
        showMessage("permission-message", friendlyError(error));
      }
    }

    function preencherListaUsuarios() {
      const select = $("permission-user");
      if (!select) return;

      const previous = select.value;
      select.replaceChildren();

      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Selecione um usuário";
      select.appendChild(placeholder);

      adminUsers.forEach(user => {
        const option = document.createElement("option");
        option.value = user.id;
        option.textContent = `${user.email || "Sem e-mail"} — ${user.role || "user"}`;
        select.appendChild(option);
      });

      if (adminUsers.some(u => u.id === previous)) select.value = previous;
      if (select.value) carregarPermissoesUsuario();
    }

    if ($("user-create-form")) {
      $("user-create-form").addEventListener("submit", async event => {
        event.preventDefault();
        const button = event.submitter;
        setLoading(button, true, "Criando usuário...");

        try {
          const email = $("new-user-email")?.value.trim();
          const password = $("new-user-password")?.value;
          const role = $("new-user-role")?.value;

          if (!email || !password || !role) throw new Error("Preencha todos os campos do usuário.");

          await adminCall("create_user", { email, password, role });
          $("user-create-form").reset();
          showMessage("user-create-message", "Usuário criado com sucesso!", "success");
          await carregarAdministracao();
        } catch (error) {
          showMessage("user-create-message", friendlyError(error));
        } finally {
          setLoading(button, false);
        }
      });
    }

    if ($("permission-user")) {
      $("permission-user").addEventListener("change", carregarPermissoesUsuario);

      // Botão de exclusão criado aqui para não exigir alteração no index.html.
      if (!$("delete-user-btn")) {
        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.id = "delete-user-btn";
        deleteButton.className = "secondary-button";
        deleteButton.textContent = "Excluir login selecionado";
        deleteButton.classList.add("perm-excluir");
        const topo = $("permission-user").closest(".perm-topo");
        if (topo) topo.appendChild(deleteButton); else $("permission-user").insertAdjacentElement("afterend", deleteButton);

        deleteButton.addEventListener("click", async () => {
          const targetId = $("permission-user").value;
          if (!targetId) {
            showMessage("permission-message", "Selecione um usuário para excluir.");
            return;
          }
          const target = adminUsers.find(u => u.id === targetId);
          if (!target) return;
          if (currentUser?.id === targetId) {
            showMessage("permission-message", "Por segurança, não é possível excluir o login que está usando agora.");
            return;
          }
          const confirmed = window.confirm(
            `Tem certeza que deseja excluir o login ${target.email || targetId}? Essa ação é permanente.`
          );
          if (!confirmed) return;

          setLoading(deleteButton, true, "Excluindo...");
          try {
            await adminCall("delete_user", { user_id: targetId });
            showMessage("permission-message", "Login excluído com sucesso.", "success");
            await carregarAdministracao();
          } catch (error) {
            showMessage("permission-message", friendlyError(error));
          } finally {
            setLoading(deleteButton, false);
          }
        });
      }
    }

    const SUPERVISOR_MODULES = [
      { key: "ead", label: "Análise Geográfica EaD — todas as subsedes" },
      { key: "metas_aprendiz", label: "Metas Aprendiz" },
      { key: "metas_estagio", label: "Metas Estágio" },
      { key: "carteira_consultores", label: "Carteira de Consultores" },
      { key: "vagas_aprendiz", label: "Vagas Aprendiz" },
      { key: "substituicoes", label: "Controle de Substituições" },
      { key: "projecao_metas", label: "Projeção de meta (sugerir a meta das subsedes dele)" },
      { key: "dashboards", label: "Dashboards" },
      { key: "contatos", label: "Contatos GERAR (organograma da equipe — parceiros)" },
      { key: "central_estagio", label: "Central de Estágio (contratos, faturamento e vagas)" },
      { key: "termos_receptivos", label: "Termos de Parceria + Receptivos e Férias" }
    ];
    // Módulos liberados por tabela própria (não passam pela função portal-admin).
    const MODULOS_TABELA = [
      { key: "contatos", tabela: "contatos_acessos", nome: "Contatos GERAR", sql: "libera-contatos.sql" },
      { key: "projecao_metas", tabela: "projecao_acessos", nome: "Projeção de meta", sql: "libera-projecao-v2.sql" },
      { key: "central_estagio", tabela: "central_acessos", nome: "Central de Estágio", sql: "central-estagio.sql" },
      { key: "termos_receptivos", tabela: "termos_acessos", nome: "Termos de Parceria / Receptivos", sql: "termos.sql" }
    ];

    const KNOWN_SUBSEDES = [
      "Ambiente Digital", "Blumenau", "Campos Gerais", "Cascavel", "Chapecó",
      "Curitiba", "EAD - SÃO PAULO", "EAD GLOBAL Estados", "Florianópolis",
      "Foz do Iguaçu", "Foz do Itajaí", "Grande Florianópolis", "Grande Floripa",
      "Guarapuava", "Joinville", "Joinville e Itajai", "Joinville+Itajaí",
      "Londrina", "Maringá", "Oeste do Paraná", "Polos Curitiba", "Ponta Grossa"
    ];

    function criarOpcaoPermissao(container, name, value, checked = false) {
      const label = document.createElement("label");
      label.className = "permission-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = name;
      input.value = value;
      input.checked = checked;
      const span = document.createElement("span");
      span.textContent = value.label || value;
      label.append(input, span);
      container.appendChild(label);
    }

    function renderizarOpcoesSupervisor(moduleKeys = [], subsedes = []) {
      const moduleList = $("permission-module-list");
      const subsedeList = $("permission-subsede-list");
      if (!moduleList || !subsedeList) return;

      moduleList.replaceChildren();
      SUPERVISOR_MODULES.forEach(module => {
        const label = document.createElement("label");
        label.className = "permission-option";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.name = "supervisor-module";
        input.value = module.key;
        input.checked = moduleKeys.includes(module.key);
        const span = document.createElement("span");
        span.textContent = module.label;
        label.append(input, span);
        moduleList.appendChild(label);
        if (module.key === "termos_receptivos") input.addEventListener("change", () => { const b = $("permission-termos-cons"); if (b) b.hidden = !input.checked; });
      });
      const boxCons = $("permission-termos-cons");
      if (boxCons) boxCons.hidden = !moduleKeys.includes("termos_receptivos");

      subsedeList.replaceChildren();
      // Lista padronizada (uma opção por regional + Polos Curitiba). Ao salvar, cada opção grava
      // todos os nomes antigos que pertencem a ela, para o acesso continuar funcionando nos dados.
      // Central de Atendimento não é regional, mas tem dados próprios (Metas Estágio) — também pode ser liberada.
      [...listaSubsedesRelatorio(), "Central de Atendimento"].filter((u, i, a) => a.findIndex(x => normalize(x) === normalize(u)) === i).forEach(opcao => {
        const label = document.createElement("label");
        label.className = "permission-option";
        const inclui = nomesDaSubsedePermissao(opcao).filter(n => normalize(n) !== normalize(opcao));
        label.dataset.subsede = [opcao, ...inclui].join(" ").toLocaleLowerCase("pt-BR");
        if (inclui.length) label.title = `Inclui: ${inclui.join(", ")}`;
        const input = document.createElement("input");
        input.type = "checkbox";
        input.name = "supervisor-subsede";
        input.value = opcao;
        input.checked = subsedes.some(s => opcaoDaSubsedeSalva(s) === opcao || (regionalMeta(s) === opcao && !/^polos\b/i.test(subsedePadrao(s))));
        const span = document.createElement("span");
        span.textContent = opcao;
        label.append(input, span);
        subsedeList.appendChild(label);
      });
      filtrarSubsedes();
    }

    function opcaoDaSubsedeSalva(nome) {
      const p = subsedePadrao(nome);
      return /^polos\b/i.test(p) ? p : regionalMeta(nome);
    }
    // Todos os nomes (antigos e padrão) que pertencem a uma opção da lista padronizada.
    function nomesDaSubsedePermissao(opcao) {
      const alvo = normalize(opcao), nomes = new Map();
      const add = n => { const t = String(n || "").trim(); if (t && !nomes.has(normalize(t))) nomes.set(normalize(t), t); };
      add(opcao);
      const opcaoPolos = /^polos\b/i.test(opcao);
      [...subsedeOriginais, ...KNOWN_SUBSEDES].forEach(n => {
        if (!opcaoPolos && /^polos\b/i.test(subsedePadrao(n))) return; // Polos Curitiba é marcada à parte
        if (normalize(regionalMeta(n)) === alvo || normalize(subsedePadrao(n)) === alvo) { add(n); add(subsedePadrao(n)); }
      });
      return [...nomes.values()];
    }

    function filtrarSubsedes() {
      const term = ($("permission-subsede-search")?.value || "").trim().toLocaleLowerCase("pt-BR");
      $("permission-subsede-list")?.querySelectorAll(".permission-option").forEach(item => {
        item.hidden = !item.dataset.subsede.includes(term);
      });
    }

    if ($("permission-subsede-search")) {
      $("permission-subsede-search").addEventListener("input", filtrarSubsedes);
    }
    if ($("select-visible-subsedes")) {
      $("select-visible-subsedes").addEventListener("click", () => {
        $("permission-subsede-list")?.querySelectorAll(".permission-option:not([hidden]) input").forEach(input => input.checked = true);
      });
    }
    if ($("clear-subsedes")) {
      $("clear-subsedes").addEventListener("click", () => {
        $("permission-subsede-list")?.querySelectorAll('input[name="supervisor-subsede"]').forEach(input => input.checked = false);
      });
    }

    // Termos + Receptivos por consultor: lista os nomes da planilha e marca os que o login já vê.
    async function carregarConsultoresTermos(userId) {
      const lista = $("permission-termos-cons-list");
      if (!lista) return;
      lista.replaceChildren();
      const bonito = n => String(n || "").trim().toLowerCase().replace(/(^|\s)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
      const [t, r, a] = await Promise.all([
        sb.from("termos_parceria").select("angariador").limit(5000).then(x => x.data || [], () => []),
        sb.from("receptivos").select("consultor").limit(5000).then(x => x.data || [], () => []),
        sb.from("termos_acessos").select("consultores, projetos").eq("user_id", userId).maybeSingle().then(x => x.data, () => null)
      ]);
      const marcados = (a?.consultores || []).map(n => normalize(n));
      document.querySelectorAll('#permission-termos-cons input[name="termos-projeto"]').forEach(i => i.checked = (a?.projetos || []).includes(i.value));
      const nomes = new Map();
      [...t.map(x => x.angariador), ...r.map(x => x.consultor), ...(a?.consultores || [])].forEach(n => { const b = bonito(n); if (b && !nomes.has(normalize(b))) nomes.set(normalize(b), b); });
      [...nomes.values()].sort((x, y) => x.localeCompare(y, "pt-BR")).forEach(n => {
        const label = document.createElement("label");
        label.className = "permission-option";
        const input = document.createElement("input");
        input.type = "checkbox"; input.name = "termos-consultor"; input.value = n; input.checked = marcados.includes(normalize(n));
        const span = document.createElement("span"); span.textContent = n;
        label.append(input, span); lista.appendChild(label);
      });
      if (!nomes.size) lista.textContent = "Nenhum consultor encontrado nas planilhas ainda.";
    }

    async function carregarPermissoesUsuario() {
      clearMessage("permission-message");
      supervisorPermissionsReady = false;

      const userId = $("permission-user")?.value;
      const dashboardContainer = $("permission-dashboard-list");
      const supervisorContainer = $("permission-supervisor-settings");
      const saveButton = $("save-permissions-btn");
      if (!dashboardContainer) return;

      dashboardContainer.replaceChildren();
      if (supervisorContainer) supervisorContainer.hidden = true;
      if (saveButton) saveButton.disabled = false;
      if (!userId) return;

      const user = adminUsers.find(u => u.id === userId);
      if (!user) return;

      if (user.role === "admin") {
        showMessage("permission-message", "Administradores possuem acesso a todos os dashboards.", "success");
        return;
      }

      if (user.role === "supervisor") {
        dashboardContainer.hidden = false;
        if (supervisorContainer) supervisorContainer.hidden = false;

        // Mostra as opções imediatamente, mas não permite salvar até confirmar
        // que as permissões atuais foram lidas do Supabase.
        renderizarOpcoesSupervisor([], []);
        if (saveButton) saveButton.disabled = true;

        try {
          if (!sb) throw new Error("O Supabase ainda não foi inicializado. Atualize a página e tente novamente.");
          // Lê as permissões pela Edge Function administrativa, que usa supabaseAdmin
          // e não depende das políticas RLS do navegador para essas tabelas.
          const result = await adminCall("get_supervisor_access", { user_id: userId });
          // "Contatos GERAR" fica numa tabela própria (contatos_acessos), não na função de permissões.
          await carregarConsultoresTermos(userId);
          const extras = (await Promise.all(MODULOS_TABELA.map(m => sb.from(m.tabela).select("user_id").eq("user_id", userId).maybeSingle()
            .then(r => r.data ? m.key : null, () => null)))).filter(Boolean);
          renderizarOpcoesSupervisor(
            [...(Array.isArray(result.module_keys) ? result.module_keys : []), ...extras],
            Array.isArray(result.subsedes) ? result.subsedes : []
          );

          const { data: dashboards, error: dashboardsError } = await sb
            .from("dashboards")
            .select("id, name, description, category, url")
            .order("name");
          if (dashboardsError) throw dashboardsError;
          const selectedDashboardIds = new Set(
            (Array.isArray(result.dashboard_ids) ? result.dashboard_ids : []).map(String)
          );
          dashboardContainer.replaceChildren();
          const dashboardTitle = document.createElement("h4");
          dashboardTitle.textContent = "Dashboards autorizados";
          dashboardContainer.appendChild(dashboardTitle);
          (dashboards || []).forEach(d => {
            const label = document.createElement("label");
            label.className = "permission-option";
            const input = document.createElement("input");
            input.type = "checkbox";
            input.name = "supervisor-dashboard";
            input.value = String(d.id);
            input.checked = selectedDashboardIds.has(String(d.id));
            const span = document.createElement("span");
            span.textContent = d.name || "Dashboard sem nome";
            label.append(input, span);
            dashboardContainer.appendChild(label);
          });

          supervisorPermissionsReady = true;
          if (saveButton) saveButton.disabled = false;
        } catch (error) {
          showMessage("permission-message", `${friendlyError(error)} As opções foram exibidas, mas o salvamento fica bloqueado para não substituir permissões que não foram carregadas.`, "error");
        }
        return;
      }

      dashboardContainer.hidden = false;
      try {
        const { data: permissions, error } = await sb
          .from("dashboard_permissions")
          .select("dashboard_id")
          .eq("user_id", userId);
        if (error) throw error;
        const ids = new Set((permissions || []).map(p => String(p.dashboard_id)));

        const { data: dashboards, error: dError } = await sb
          .from("dashboards")
          .select("id, name, description, category, url")
          .order("name");
        if (dError) throw dError;

        (dashboards || []).forEach(d => {
          const label = document.createElement("label");
          label.className = "permission-option";
          const input = document.createElement("input");
          input.type = "checkbox";
          input.value = d.id;
          input.checked = ids.has(String(d.id));
          const span = document.createElement("span");
          span.textContent = d.name || "Dashboard sem nome";
          label.append(input, span);
          dashboardContainer.appendChild(label);
        });
      } catch (error) {
        showMessage("permission-message", friendlyError(error));
      }
    }

    if ($("save-permissions-btn")) {
      $("save-permissions-btn").addEventListener("click", async () => {
        const userId = $("permission-user")?.value;
        if (!userId) return showMessage("permission-message", "Selecione um usuário primeiro.");

        const user = adminUsers.find(u => u.id === userId);
        if (user?.role === "admin") {
          return showMessage("permission-message", "Administradores já possuem acesso a todos os dashboards.");
        }

        const button = $("save-permissions-btn");
        setLoading(button, true, "Salvando...");
        try {
          if (user?.role === "supervisor") {
            if (!supervisorPermissionsReady) {
              throw new Error("As permissões atuais do supervisor ainda não foram carregadas. Atualize a página e tente novamente antes de salvar.");
            }
            const marcados = [...$("permission-module-list").querySelectorAll('input[name="supervisor-module"]:checked')].map(i => i.value);
            // Contatos, Projeção, Central e Termos ficam em tabelas próprias (a função portal-admin não aceita esses módulos).
            const module_keys = marcados.filter(k => !MODULOS_TABELA.some(m => m.key === k));
            const subsedes = [...new Set([...$("permission-subsede-list").querySelectorAll('input[name="supervisor-subsede"]:checked')]
              .flatMap(i => nomesDaSubsedePermissao(i.value)))];
            // Listas vazias são permitidas: isso possibilita retirar totalmente o acesso a módulos ou subsedes.
            const dashboard_ids = [...$("permission-dashboard-list").querySelectorAll('input[name="supervisor-dashboard"]:checked')].map(i => i.value);
            await adminCall("set_supervisor_access", { user_id: userId, module_keys, subsedes });
            const falhas = [];
            for (const m of MODULOS_TABELA) {
              const linha = m.key === "termos_receptivos"
                ? { user_id: userId, consultores: [...document.querySelectorAll('#permission-termos-cons-list input[name="termos-consultor"]:checked')].map(i => i.value),
                    projetos: [...document.querySelectorAll('#permission-termos-cons input[name="termos-projeto"]:checked')].map(i => i.value) }
                : { user_id: userId };
              let r = marcados.includes(m.key)
                ? await sb.from(m.tabela).upsert(linha, { onConflict: "user_id" })
                : await sb.from(m.tabela).delete().eq("user_id", userId);
              if (r.error && linha.consultores && /consultores|projetos/i.test(r.error.message || "")) {
                falhas.push("Termos por consultor/projeto (falta rodar o termos-v5.sql no Supabase)"); continue;
              }
              if (r.error) falhas.push(/does not exist|schema cache|Could not find/i.test(r.error.message || "")
                ? `${m.nome} (falta rodar o ${m.sql} no Supabase)` : `${m.nome} (${friendlyError(r.error)})`);
            }
            if (falhas.length) throw new Error(`Os outros módulos foram salvos, mas estes não: ${falhas.join("; ")}.`);
            await adminCall("set_permissions", { user_id: userId, dashboard_ids });
            showMessage("permission-message", "Módulos, subsedes e dashboards do supervisor salvos com sucesso!", "success");
          } else {
            const ids = [...$("permission-dashboard-list").querySelectorAll('input[type="checkbox"]:checked')].map(i => i.value);
            await adminCall("set_permissions", { user_id: userId, dashboard_ids: ids });
            showMessage("permission-message", "Permissões salvas com sucesso!", "success");
          }
        } catch (error) {
          showMessage("permission-message", friendlyError(error));
        } finally {
          setLoading(button, false);
        }
      });
    }

    function renderizarDashboardsAdministrativos() {
      const container = $("admin-dashboard-list");
      if (!container) return;
      container.replaceChildren();

      allDashboards.forEach(d => {
        const item = document.createElement("article");
        item.className = "admin-dashboard-item";

        const title = document.createElement("strong");
        title.textContent = d.name || "Dashboard sem nome";

        const desc = document.createElement("p");
        desc.textContent = `${d.category || "outros"} — ID: ${d.id}`;

        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.textContent = "Editar";
        editButton.addEventListener("click", () => editarDashboard(d.id));

        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.textContent = "Excluir";
        deleteButton.addEventListener("click", () => excluirDashboard(d.id));

        item.append(title, desc, editButton, deleteButton);
        container.appendChild(item);
      });
    }

    function editarDashboard(id) {
      const d = allDashboards.find(item => String(item.id) === String(id));
      if (!d) return;

      $("dashboard-id").value = d.id ?? "";
      $("dashboard-name").value = d.name ?? "";
      $("dashboard-description").value = d.description ?? "";
      $("dashboard-category").value = d.category || "outros";
      $("dashboard-url").value = d.url ?? "";

      const submitButton = $("dashboard-form")?.querySelector('button[type="submit"]');
      if (submitButton) submitButton.textContent = "Salvar alterações";

      let cancelButton = $("dashboard-cancel-edit");
      if (!cancelButton && $("dashboard-form")) {
        cancelButton = document.createElement("button");
        cancelButton.type = "button";
        cancelButton.id = "dashboard-cancel-edit";
        cancelButton.textContent = "Cancelar edição";
        cancelButton.addEventListener("click", limparFormularioDashboard);
        const submit = $("dashboard-form").querySelector('button[type="submit"]');
        submit?.parentElement?.appendChild(cancelButton);
      }
      if (cancelButton) cancelButton.hidden = false;

      showMessage("dashboard-form-message", `Editando: ${d.name || d.id}`, "success");
      $("dashboard-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
      $("dashboard-name")?.focus();
    }

    function limparFormularioDashboard() {
      $("dashboard-form")?.reset();
      const submitButton = $("dashboard-form")?.querySelector('button[type="submit"]');
      if (submitButton) submitButton.textContent = "Salvar dashboard";
      const cancelButton = $("dashboard-cancel-edit");
      if (cancelButton) cancelButton.hidden = true;
      clearMessage("dashboard-form-message");
    }

    async function excluirDashboard(id) {
      const d = allDashboards.find(item => String(item.id) === String(id));
      if (!d) return;

      const confirmed = window.confirm(
        `Tem certeza que deseja excluir o dashboard "${d.name || d.id}" do portal? Essa ação não pode ser desfeita.`
      );
      if (!confirmed) return;

      try {
        // Remove primeiro as permissões vinculadas para evitar falha por chave estrangeira.
        const { error: permissionsError } = await sb
          .from("dashboard_permissions")
          .delete()
          .eq("dashboard_id", d.id);
        if (permissionsError) throw permissionsError;

        const { error } = await sb.from("dashboards").delete().eq("id", d.id);
        if (error) throw error;

        if (String($("dashboard-id")?.value || "") === String(d.id)) {
          limparFormularioDashboard();
        }

        showMessage("dashboard-form-message", "Dashboard excluído do portal.", "success");
        await carregarDashboards();
        if (currentProfile?.role === "admin") await carregarAdministracao();
      } catch (error) {
        showMessage(
          "dashboard-form-message",
          `Não foi possível excluir o dashboard. Verifique as permissões de exclusão no Supabase. ${friendlyError(error)}`
        );
      }
    }

    if ($("dashboard-form")) {
      $("dashboard-form").addEventListener("submit", async event => {
        event.preventDefault();
        const button = event.submitter;
        setLoading(button, true, "Salvando...");

        try {
          const d = {
            id: $("dashboard-id").value.trim(),
            name: $("dashboard-name").value.trim(),
            description: $("dashboard-description").value.trim(),
            category: $("dashboard-category").value,
            url: $("dashboard-url").value.trim()
          };

          if (!d.id || !d.name || !d.description || !isSafeDashboardUrl(d.url)) {
            throw new Error("Preencha todos os campos e informe uma URL válida.");
          }

          const { error } = await sb.from("dashboards").upsert(d, { onConflict: "id" });
          if (error) throw error;

          showMessage("dashboard-form-message", "Dashboard salvo com sucesso!", "success");
          limparFormularioDashboard();
          await carregarDashboards();

          if (currentProfile?.role === "admin") await carregarAdministracao();
        } catch (error) {
          showMessage("dashboard-form-message", friendlyError(error));
        } finally {
          setLoading(button, false);
        }
      });
    }

    // ==================================================
    // SUBSTITUIÇÕES — ACESSO
    // ==================================================

    function dashboardEhSubstituicoes(d) {
      const nome = normalize(d?.name);
      const id = normalize(d?.id);
      return nome.includes("bi de substituicoes") ||
        nome.includes("bi substituicoes") ||
        id === "bi_substituicoes" ||
        id === "bi-substituicoes";
    }

    let memoriaFiltrosSub = null;

    function configurarAcessoSubstituicoes() {
      const section = $("substituicoes-section");
      const nav = $("substituicoes-nav-link");
      if (!section || !nav) return;

      const allowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("substituicoes")) ||
        (!["supervisor", "consultor"].includes(currentProfile?.role) && allDashboards.some(dashboardEhSubstituicoes));
      section.hidden = !allowed;
      nav.hidden = !allowed;

      if (allowed && !subInicializado) {
        subInicializado = true;
        prepararInterfaceSubstituicoes();
        carregarSubstituicoes().catch(error => mostrarErroSubstituicoes(friendlyError(error)));
      }
    }

    function prepararInterfaceSubstituicoes() {
      if ($("substituicoes-atualizar")) {
        $("substituicoes-atualizar").addEventListener("click", async () => {
          const button = $("substituicoes-atualizar");
          setLoading(button, true, "Atualizando...");
          try {
            await carregarSubstituicoes();
          } catch (error) {
            mostrarErroSubstituicoes(friendlyError(error));
          } finally {
            setLoading(button, false);
          }
        });
      }

      [
        "sub-filtro-subsede", "sub-filtro-angariador", "sub-filtro-ano",
        "sub-filtro-periodo-fechamento", "sub-filtro-situacao"
      ].forEach(id => {
        if ($(id)) $(id).addEventListener("change", () => {
          subPaginaAtual = 1;
          renderizarBISelecionado();
        });
      });

      $("sub-exportar")?.addEventListener("click", exportarSubstituicoes);

      if ($("sub-pagina-anterior")) {
        $("sub-pagina-anterior").addEventListener("click", () => {
          if (subPaginaAtual > 1) {
            subPaginaAtual--;
            renderizarBISelecionado();
          }
        });
      }

      if ($("sub-pagina-proxima")) {
        $("sub-pagina-proxima").addEventListener("click", () => {
          const totalPaginas = Math.max(1, Math.ceil(obterRegistrosFiltrados().length / SUB_PAGE_SIZE));
          if (subPaginaAtual < totalPaginas) {
            subPaginaAtual++;
            renderizarBISelecionado();
          }
        });
      }
    }

    function mostrarErroSubstituicoes(message) {
      definirMensagemSubstituicoes(message, "error");
    }

    async function carregarSubstituicoes() {
      if (!sb || !currentUser || !currentProfile) return;
      definirMensagemSubstituicoes("Carregando dados de substituições...");

      // Várias páginas ao mesmo tempo (mais rápido).
      const all = await lerEmParalelo(({ contar }) => sb.from(SUB_VIEW).select(SUB_FIELDS.join(","), contar ? { count: "exact" } : undefined));

      subRegistros = all.map(normalizarRegistroSubstituicao);
      subPaginaAtual = 1;
      preencherFiltrosSubstituicoes();
      if (!memoriaFiltrosSub) memoriaFiltrosSub = lembrarFiltros("substituicoes",
        ["sub-filtro-subsede", "sub-filtro-angariador", "sub-filtro-ano", "sub-filtro-periodo-fechamento", "sub-filtro-situacao"]);
      memoriaFiltrosSub.restaurar();

      definirMensagemSubstituicoes(`${subRegistros.length.toLocaleString("pt-BR")} registros carregados.`);
      renderizarBISelecionado();

      const atrasadas = subRegistros.filter(r => r._atrasada);
      const graves = atrasadas.filter(r => (r._dias ?? 0) > 60);
      const pendentes = subRegistros.filter(r => !r._realizada && !r._atrasada);
      const porSubsede = agruparContagem(atrasadas, r => r.subsede).slice(0, 3)
        .map(([nome, n]) => `${nome} (${n})`).join(", ");
      atualizarResumoInicio("substituicoes", {
        cards: [{
          titulo: "Substituições em atraso", valor: atrasadas.length,
          detalhe: `${pendentes.length.toLocaleString("pt-BR")} pendentes ainda no prazo`,
          alvo: "#substituicoes-section", tom: atrasadas.length ? "alerta" : "ok"
        }],
        alertas: atrasadas.length ? [{
          nivel: graves.length ? "alto" : "medio", alvo: "#substituicoes-section",
          texto: `${atrasadas.length} substituição(ões) atrasada(s) há mais de 30 dias` +
            (graves.length ? `, ${graves.length} há mais de 60` : "") + (porSubsede ? ` · Mais atrasos: ${porSubsede}` : "")
        }] : []
      });
    }

    function normalizarRegistroSubstituicao(row) {
      const situacao = normalize(row.situacao_substituicao);
      const status = normalize(row.status_da_substituicao);
      const jovemFoiSubstituido = normalize(row.jovem_foi_substituido);
      const outroFechamento = ehSim(row.substituido_em_outro_fechamento);
      const faixa = normalize(row.faixa_de_atraso);
      const prazo = normalize(row.dentro_do_prazo);

      const sinalRealizada =
        situacao.includes("substituido realizado") ||
        status.includes("realizado") ||
        (temValor(jovemFoiSubstituido) && !ehNao(jovemFoiSubstituido)) ||
        temValor(row.jovem_substituto) ||
        outroFechamento ||
        (temValor(row.fechamento_da_substituicao) && !ehNao(row.fechamento_da_substituicao));

      const declaradaPendente =
        situacao.includes("nao substituido") ||
        status.includes("nao substituido") ||
        situacao.includes("nao realizada") ||
        status.includes("nao realizada");

      const realizada = sinalRealizada && !declaradaPendente;

      const dias = numeroSeguro(row.dias_pendentes) ??
        numeroSeguro(row.dias_em_aberto) ??
        numeroSeguro(row.dias_ate_substituicao);

      const faixaNoFechamento = faixa.includes("no fechamento");
      const faixaAtrasada = /31 a 60|61 a 90|mais de 90|acima de 90|acima de 60|mais de 60|atraso/.test(faixa);

      const atrasada = !realizada && !faixaNoFechamento &&
        ((dias !== null && dias > 30) || (dias === null && faixaAtrasada && prazo !== "sim"));

      const periodoFechamento = valorTexto(row.periodo_fechamento, "");
      const mes = valorTexto(
        row.mes_fechamento || periodoFechamento || row.mes_fechamento_da_substituicao ||
        row.mes_ano_desligamento || row.mes_da_substituicao,
        "Sem mês"
      );

      const anoExtraido = String(
        periodoFechamento || row.mes_fechamento || row.mes_ano_desligamento ||
        row.data_desligamento || ""
      ).match(/20\d{2}/)?.[0] || "Sem ano";

      return {
        ...row,
        subsede_original: row.subsede,
        subsede: subsedePadrao(row.subsede),
        _realizada: realizada,
        _realizadaCerta: realizada && !outroFechamento,
        _realizadaOutro: realizada && outroFechamento,
        _atrasada: atrasada,
        _situacao: realizada ? "realizada" : atrasada ? "atrasada" : "pendente",
        _dias: dias,
        _mes: mes,
        _ano: valorTexto(row.ano_fechamento, "") || anoExtraido,
        _periodoFechamento: periodoFechamento,
        _prioridade: realizada ? "Resolvida" : atrasada ? "Atrasada" : valorTexto(row.prioridade, "Normal")
      };
    }

    // ==================================================
    // FILTROS DINÂMICOS
    // ==================================================

    function preencherSelectDinamico({ id, values, placeholder, preserveValue = true, descending = false }) {
      const select = $(id);
      if (!select) return;

      const current = preserveValue ? select.value : "";
      const unique = [...new Set(values.map(v => String(v ?? "").trim()).filter(Boolean))];

      unique.sort((a, b) => descending
        ? b.localeCompare(a, "pt-BR", { numeric: true })
        : a.localeCompare(b, "pt-BR", { numeric: true }));

      select.replaceChildren();

      const optionAll = document.createElement("option");
      optionAll.value = "";
      optionAll.textContent = placeholder;
      select.appendChild(optionAll);

      unique.forEach(value => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        select.appendChild(option);
      });

      if (unique.includes(current)) select.value = current;
    }

    function preencherFiltrosSubstituicoes() {
      preencherSelectDinamico({ id: "sub-filtro-subsede", values: subRegistros.map(r => r.subsede), placeholder: "Todas as subsedes" });
      preencherSelectDinamico({ id: "sub-filtro-angariador", values: subRegistros.map(r => r.angariador), placeholder: "Todos os angariadores" });
      preencherSelectDinamico({ id: "sub-filtro-ano", values: subRegistros.map(r => r._ano).filter(a => a && a !== "Sem ano"), placeholder: "Todos os anos", descending: true });
      preencherSelectDinamico({ id: "sub-filtro-periodo-fechamento", values: subRegistros.map(r => r._periodoFechamento), placeholder: "Todos os períodos", descending: true });
    }

    function obterRegistrosFiltrados() {
      const subsede = $("sub-filtro-subsede")?.value || "";
      const angariador = $("sub-filtro-angariador")?.value || "";
      const ano = $("sub-filtro-ano")?.value || "";
      const periodo = $("sub-filtro-periodo-fechamento")?.value || "";
      const situacao = $("sub-filtro-situacao")?.value || "";

      return subRegistros.filter(r =>
        (!subsede || String(r.subsede || "").trim() === subsede) &&
        (!angariador || String(r.angariador || "").trim() === angariador) &&
        (!ano || r._ano === ano) &&
        (!periodo || r._periodoFechamento === periodo) &&
        (!situacao || r._situacao === situacao)
      );
    }

    function renderizarBISelecionado() {
      const rows = obterRegistrosFiltrados();
      const totalPaginas = Math.max(1, Math.ceil(rows.length / SUB_PAGE_SIZE));
      if (subPaginaAtual > totalPaginas) subPaginaAtual = totalPaginas;

      atualizarIndicadoresSubstituicoes(rows);
      renderizarGraficosSubstituicoes(rows);
      renderizarTabelaSubstituicoes(rows);
    }

    function atualizarIndicadoresSubstituicoes(rows) {
      const values = {
        "sub-total": rows.length,
        "sub-realizadas": rows.filter(r => r._realizada).length,
        "sub-pendentes": rows.filter(r => !r._realizada && !r._atrasada).length,
        "sub-atrasadas": rows.filter(r => r._atrasada).length
      };

      Object.entries(values).forEach(([id, value]) => {
        if ($(id)) $(id).textContent = value.toLocaleString("pt-BR");
      });
    }

    // ==================================================
    // GRÁFICOS DE SUBSTITUIÇÕES
    // ==================================================

    function destruirGraficosSubstituicoes() {
      Object.values(subGraficos).forEach(chart => chart?.destroy?.());
      subGraficos = {};
    }

    const pluginRotulosSubstituicoes = {
      id: "rotulosSubstituicoes",
      afterDatasetsDraw(chart) {
        const { ctx } = chart;
        ctx.save();
        ctx.font = "600 11px Arial, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        chart.data.datasets.forEach((dataset, datasetIndex) => {
          const meta = chart.getDatasetMeta(datasetIndex);
          if (meta.hidden) return;

          meta.data.forEach((element, index) => {
            const value = dataset.data[index];
            if (value === null || value === undefined || !Number.isFinite(Number(value))) return;
            if (chart.config.type === "doughnut" && Number(value) === 0) return;

            const position = element.tooltipPosition();
            const isHorizontal = chart.options.indexAxis === "y";

            ctx.fillStyle = chart.config.type === "doughnut" ? "#ffffff" : "#263746";
            ctx.textAlign = isHorizontal ? "left" : "center";

            const x = isHorizontal ? position.x + 7 : position.x;
            const y = isHorizontal ? position.y : position.y - 10;
            ctx.fillText(Number(value).toLocaleString("pt-BR"), x, y);
          });
        });

        ctx.restore();
      }
    };

    function criarGraficoSubstituicoes(id, config) {
      const canvas = $(id);
      if (!canvas || typeof Chart === "undefined") return;

      if (subGraficos[id]) subGraficos[id].destroy();

      subGraficos[id] = new Chart(canvas, {
        ...config,
        plugins: [...(config.plugins || []), ...(config.semRotulosPadrao ? [] : [pluginRotulosSubstituicoes])]
      });
    }

    function agruparContagem(rows, keyFn) {
      const map = new Map();

      rows.forEach(row => {
        const label = String(keyFn(row) || "Não informado").trim();
        map.set(label, (map.get(label) || 0) + 1);
      });

      return [...map.entries()].sort((a, b) => b[1] - a[1]);
    }

    function ordenarPeriodosMensais(periodos) {
      const meses = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

      return [...periodos].sort((a, b) => {
        const anoA = Number(String(a[0]).match(/20\d{2}/)?.[0] || 0);
        const anoB = Number(String(b[0]).match(/20\d{2}/)?.[0] || 0);
        if (anoA !== anoB) return anoA - anoB;

        const mesA = normalize(a[0]);
        const mesB = normalize(b[0]);
        const indexA = meses.findIndex(m => mesA.includes(m));
        const indexB = meses.findIndex(m => mesB.includes(m));

        if (indexA !== -1 && indexB !== -1 && indexA !== indexB) return indexA - indexB;
        return String(a[0]).localeCompare(String(b[0]), "pt-BR", { numeric: true });
      });
    }

    function opcoesGraficoSubstituicoes() {
      return {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: "index" },
        // ChartDataLabels é registrado globalmente pela Carteira; aqui os números
        // já são desenhados por pluginRotulosSubstituicoes.
        plugins: { legend: { position: "bottom" }, tooltip: { enabled: true }, datalabels: { display: false } },
        scales: {
          x: { ticks: { maxRotation: 45, minRotation: 0 }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { precision: 0 } }
        }
      };
    }

    function renderizarGraficosSubstituicoes(rows) {
      if (typeof Chart === "undefined") {
        mostrarErroSubstituicoes("A biblioteca Chart.js não carregou.");
        return;
      }
      const COR = { certa: "#1f9d6b", outra: "#7c5cc4", pend: "#3b82c4", atraso: "#d6574f", navy: "#17365d", cinza: "#9aa7b8" };
      const num = v => Number(v || 0).toLocaleString("pt-BR");
      const pct = (v, t) => t > 0 ? `${(v / t * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "0%";
      const fonte = { family: "Manrope, Arial, sans-serif" };
      const legenda = { position: "bottom", labels: { usePointStyle: true, pointStyle: "rectRounded", boxWidth: 10, boxHeight: 10, padding: 16, color: "#34445a", font: { ...fonte, size: 12, weight: "600" } } };
      const dica = { backgroundColor: "#102744", padding: 12, cornerRadius: 8, titleFont: { ...fonte, weight: "700" }, bodyFont: { ...fonte } };
      const semEixo = { display: false, grid: { display: false } };
      const STATUS = [
        { label: "Fechadas no período correto", key: r => r._realizadaCerta, cor: COR.certa },
        { label: "Fechadas em outro período", key: r => r._realizadaOutro, cor: COR.outra },
        { label: "Pendentes", key: r => !r._realizada && !r._atrasada, cor: COR.pend },
        { label: "Em atraso", key: r => r._atrasada, cor: COR.atraso }
      ];
      // Total em cima (ou no fim) de cada barra empilhada.
      const totalNaBarra = horizontal => ({ id: "totalNaBarra", afterDatasetsDraw(chart) {
        const { ctx } = chart, n = chart.data.labels.length, vis = chart.data.datasets.map((_, k) => chart.isDatasetVisible(k));
        ctx.save(); ctx.font = `800 11.5px Manrope, Arial, sans-serif`; ctx.fillStyle = COR.navy;
        for (let i = 0; i < n; i++) {
          let tot = 0, ponta = null;
          chart.data.datasets.forEach((d, k) => { if (!vis[k]) return; tot += Number(d.data[i]) || 0; const el = chart.getDatasetMeta(k).data[i]; if (el && (Number(d.data[i]) || 0) > 0) ponta = el; });
          if (!ponta || !tot) continue;
          if (horizontal) { ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(num(tot), ponta.x + 8, ponta.y); }
          else { ctx.textAlign = "center"; ctx.textBaseline = "bottom"; ctx.fillText(num(tot), ponta.x, ponta.y - 6); }
        }
        ctx.restore();
      } });
      // Número dentro de cada pedaço, só quando cabe.
      const rotuloDentro = (minimo) => ({ display: ctx => (Number(ctx.dataset.data[ctx.dataIndex]) || 0) >= minimo, color: "#ffffff", font: { ...fonte, weight: "800", size: 10.5 }, formatter: v => num(v), anchor: "center", align: "center", clip: true });

      // 1) Evolução mensal: barras empilhadas por situação, com o total em cima.
      const nomeMes = t => { const m = String(t).match(/([a-zçã]+)[\s/-]*(?:de\s+)?(\d{4})/i); if (!m) return String(t); return `${m[1].slice(0, 3).toLowerCase()}/${m[2].slice(2)}`; };
      const meses = ordenarPeriodosMensais(agruparContagem(rows, r => r._mes));
      const porMes = STATUS.map(st => meses.map(([mes]) => rows.filter(r => r._mes === mes && st.key(r)).length));
      const maxMes = Math.max(1, ...meses.map((_, i) => porMes.reduce((t, d) => t + d[i], 0)));
      criarGraficoSubstituicoes("sub-grafico-mensal", {
        type: "line", semRotulosPadrao: true,
        data: { labels: meses.map(([m]) => nomeMes(m)), datasets: STATUS.map((st, k) => ({
          label: st.label, data: porMes[k], borderColor: st.cor, borderWidth: 3, tension: .35, cubicInterpolationMode: "monotone",
          backgroundColor: ctx => { const a = ctx.chart.chartArea; if (!a) return st.cor + "14"; const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom); g.addColorStop(0, st.cor + "26"); g.addColorStop(1, st.cor + "00"); return g; },
          fill: "start", pointRadius: 5, pointHoverRadius: 7, pointBackgroundColor: "#ffffff", pointBorderColor: st.cor, pointBorderWidth: 2.5,
          // Número em cada ponto (zeros não aparecem; os que encavalam somem sozinhos e aparecem ao passar o mouse).
          datalabels: { display: ctx => (Number(ctx.dataset.data[ctx.dataIndex]) || 0) > 0 ? "auto" : false, align: "top", anchor: "end", offset: 6,
            color: st.cor, font: { ...fonte, weight: "800", size: 11 }, backgroundColor: "#ffffff", borderColor: st.cor + "66", borderWidth: 1, borderRadius: 7,
            padding: { top: 2, bottom: 2, left: 6, right: 6 }, formatter: v => num(v) } })) },
        options: { responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
          interaction: { mode: "index", intersect: false }, layout: { padding: { top: 30, left: 14, right: 22 } },
          plugins: { legend: { ...legenda, labels: { ...legenda.labels, pointStyle: "circle" } }, tooltip: { ...dica, callbacks: {
            label: c => ` ${c.dataset.label}: ${num(c.raw)}`,
            footer: items => `Total do mês: ${num(items.reduce((t, i) => t + (Number(i.raw) || 0), 0))}` } } },
          scales: { x: { grid: { display: false }, border: { display: false }, ticks: { color: "#5b6b80", font: { ...fonte, size: 12, weight: "700" } } },
            y: { ...semEixo, beginAtZero: true, grace: "14%" } } }
      });

      // 2) Por subsede: barras deitadas e empilhadas por situação, total no fim.
      const subsedes = agruparContagem(rows, r => r.subsede).slice(0, 12);
      const porSub = STATUS.map(st => subsedes.map(([sub]) => rows.filter(r => String(r.subsede || "Não informado").trim() === sub && st.key(r)).length));
      criarGraficoSubstituicoes("sub-grafico-subsede", {
        type: "bar", semRotulosPadrao: true, plugins: [totalNaBarra(true)],
        data: { labels: subsedes.map(i => i[0]), datasets: STATUS.map((st, k) => ({
          label: st.label, data: porSub[k], backgroundColor: st.cor, borderColor: "#ffffff", borderWidth: { right: 2 }, borderRadius: 4, borderSkipped: false,
          maxBarThickness: 22, categoryPercentage: .78, datalabels: rotuloDentro(Math.max(25, subsedes[0]?.[1] * .06 || 25)) })) },
        options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
          interaction: { mode: "index", intersect: false, axis: "y" }, layout: { padding: { right: 46 } },
          plugins: { legend: legenda, tooltip: { ...dica, callbacks: {
            label: c => ` ${c.dataset.label}: ${num(c.raw)}`,
            footer: items => { const t = items.reduce((s2, i) => s2 + (Number(i.raw) || 0), 0); const f = items.filter(i => i.datasetIndex < 2).reduce((s2, i) => s2 + (Number(i.raw) || 0), 0); return `Total: ${num(t)} · fechadas: ${pct(f, t)}`; } } } },
          scales: { x: { ...semEixo, stacked: true, beginAtZero: true },
            y: { stacked: true, grid: { display: false }, border: { display: false }, ticks: { color: "#34445a", font: { ...fonte, size: 12, weight: "700" } } } } }
      });

      // 3) Motivos: barras deitadas com quantidade e % do total.
      const motivos = agruparContagem(rows, r => r.motivo || "Não informado").slice(0, 10);
      const totalReg = rows.length;
      criarGraficoSubstituicoes("sub-grafico-motivos", {
        type: "bar", semRotulosPadrao: true,
        data: { labels: motivos.map(i => i[0]), datasets: [{ label: "Registros", data: motivos.map(i => i[1]),
          backgroundColor: motivos.map(([m], k) => /n[aã]o informado/i.test(m) ? COR.cinza : `rgba(23, 54, 93, ${Math.max(.45, 1 - k * .06)})`),
          borderRadius: 6, borderSkipped: false, maxBarThickness: 22, categoryPercentage: .78,
          datalabels: { display: true, anchor: "end", align: "end", offset: 6, color: COR.navy, font: { ...fonte, weight: "800", size: 11 },
            formatter: v => `${num(v)}  ·  ${pct(v, totalReg)}` } }] },
        options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: { duration: 300 }, layout: { padding: { right: 96 } },
          plugins: { legend: { display: false }, tooltip: { ...dica, callbacks: { label: c => ` ${num(c.raw)} registros (${pct(c.raw, totalReg)} do total)` } } },
          scales: { x: { ...semEixo, beginAtZero: true }, y: { grid: { display: false }, border: { display: false }, ticks: { color: "#34445a", font: { ...fonte, size: 12, weight: "600" } } } } }
      });

      // 4) Situação: rosca com o total no meio e o % em cada fatia.
      const valores = STATUS.map(st => rows.filter(st.key).length), total = valores.reduce((t, v) => t + v, 0);
      const fechadas = valores[0] + valores[1];
      // Texto do meio proporcional ao tamanho do furo (não estoura quando o gráfico fica pequeno).
      const centro = { id: "centroRosca", afterDraw(chart) {
        const m = chart.getDatasetMeta(0).data[0]; if (!m) return;
        const r = m.innerRadius || 50, { ctx } = chart;
        ctx.save(); ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillStyle = COR.navy; ctx.font = `800 ${Math.round(r * .36)}px Manrope, Arial, sans-serif`; ctx.fillText(num(total), m.x, m.y - r * .16);
        ctx.fillStyle = "#6b7a8f"; ctx.font = `600 ${Math.max(10, Math.round(r * .15))}px Manrope, Arial, sans-serif`; ctx.fillText("registros", m.x, m.y + r * .14);
        ctx.fillStyle = COR.certa; ctx.font = `800 ${Math.max(10, Math.round(r * .15))}px Manrope, Arial, sans-serif`; ctx.fillText(`${pct(fechadas, total)} fechadas`, m.x, m.y + r * .38);
        ctx.restore();
      } };
      const largo = ($("sub-grafico-situacao")?.parentElement?.clientWidth || 600) >= 520;
      criarGraficoSubstituicoes("sub-grafico-situacao", {
        type: "doughnut", semRotulosPadrao: true, plugins: [centro],
        data: { labels: STATUS.map(st => st.label), datasets: [{ data: valores, backgroundColor: STATUS.map(st => st.cor), borderColor: "#ffffff", borderWidth: 4, borderRadius: 6, spacing: 2, hoverOffset: 10,
          // Na fatia só o %, e só se couber; o número fica na legenda ao lado.
          datalabels: { display: ctx => total > 0 && ctx.dataset.data[ctx.dataIndex] / total >= .08, color: "#ffffff", font: { ...fonte, weight: "800", size: 12 },
            formatter: v => pct(v, total) } }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: "64%", radius: "92%", animation: { duration: 300 }, layout: { padding: 6 },
          plugins: {
            legend: { position: largo ? "right" : "bottom", align: "center",
              labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 10, boxHeight: 10, padding: largo ? 18 : 12, color: "#34445a", font: { ...fonte, size: 13, weight: "700" },
                generateLabels: chart => chart.data.labels.map((l, k) => ({ text: `${l}   ${num(valores[k])} · ${pct(valores[k], total)}`, fillStyle: STATUS[k].cor, strokeStyle: STATUS[k].cor,
                  pointStyle: "circle", hidden: !chart.getDataVisibility(k), index: k, fontColor: chart.getDataVisibility(k) ? "#34445a" : "#a3afbd" })) } },
            tooltip: { ...dica, callbacks: { label: c => ` ${c.label}: ${num(c.raw)} (${pct(c.raw, total)})` } } } }
      });
    }

    // ==================================================
    // TABELA E PAGINAÇÃO DE SUBSTITUIÇÕES
    // ==================================================

    function criarCelulaTabela(value, row) {
      const td = document.createElement("td");
      td.textContent = valorTexto(value);
      if (row) td.title = String(value ?? "");
      return td;
    }

    function renderizarTabelaSubstituicoes(rows) {
      const tbody = $("sub-tabela-corpo");
      const contagem = $("sub-tabela-contagem");
      if (!tbody) return;
      tbody.replaceChildren();

      if (contagem) contagem.textContent = `${rows.length.toLocaleString("pt-BR")} registros`;

      const sorted = [...rows].sort((a, b) => (b._dias ?? -1) - (a._dias ?? -1));
      const totalPaginas = Math.max(1, Math.ceil(sorted.length / SUB_PAGE_SIZE));
      if (subPaginaAtual > totalPaginas) subPaginaAtual = totalPaginas;
      if (subPaginaAtual < 1) subPaginaAtual = 1;

      if (!sorted.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 8;
        td.textContent = "Nenhum registro encontrado para os filtros selecionados.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        atualizarPaginacaoSubstituicoes(0, 0, 0, 1);
        return;
      }

      const inicio = (subPaginaAtual - 1) * SUB_PAGE_SIZE;
      const fim = Math.min(inicio + SUB_PAGE_SIZE, sorted.length);

      sorted.slice(inicio, fim).forEach(r => {
        const tr = document.createElement("tr");

        const situacao = r._realizada
          ? (r._realizadaOutro ? "Fechada em outro período" : "Fechada no período correto")
          : r._atrasada ? "Em atraso" : "Pendente";

        const fechamento = valorTexto(
          r.periodo_fechamento || r.mes_fechamento || r.fim_fechamento ||
          r.inicio_fechamento || r.mes_da_substituicao
        );

        [
          r.subsede, r.jovem, r.empresa, r.motivo, fechamento,
          r._dias, situacao, r._prioridade
        ].forEach((value, index) => {
          tr.appendChild(criarCelulaTabela(index === 5 && value == null ? "—" : value, r));
        });

        tbody.appendChild(tr);
      });

      atualizarPaginacaoSubstituicoes(sorted.length, inicio + 1, fim, totalPaginas);
    }

    function situacaoSubstituicao(r) {
      return r._realizada
        ? (r._realizadaOutro ? "Fechada em outro período" : "Fechada no período correto")
        : r._atrasada ? "Em atraso" : "Pendente";
    }

    function exportarSubstituicoes() {
      const rows = [...obterRegistrosFiltrados()].sort((a, b) => (b._dias ?? -1) - (a._dias ?? -1));
      const fechamento = r => valorTexto(r.periodo_fechamento || r.mes_fechamento || r.fim_fechamento || r.inicio_fechamento || r.mes_da_substituicao, "");
      const filtro = ["sub-filtro-subsede", "sub-filtro-angariador", "sub-filtro-ano", "sub-filtro-periodo-fechamento", "sub-filtro-situacao"]
        .map(id => $(id)?.selectedOptions?.[0]).filter(o => o && o.value).map(o => o.textContent.trim()).join(" · ") || "Todos";
      const porSubsede = new Map();
      rows.forEach(r => {
        const k = r.subsede || "Não informado";
        if (!porSubsede.has(k)) porSubsede.set(k, { total: 0, realizadas: 0, pendentes: 0, atrasadas: 0, mais60: 0 });
        const x = porSubsede.get(k);
        x.total++;
        if (r._realizada) x.realizadas++; else if (r._atrasada) x.atrasadas++; else x.pendentes++;
        if (r._atrasada && (r._dias ?? 0) > 60) x.mais60++;
      });
      baixarExcel(`substituicoes-${dataArquivo()}.xlsx`, [
        { nome: "Resumo por subsede", titulo: `Substituições — resumo por subsede · ${filtro}`,
          colunas: [{ titulo: "Subsede" }, { titulo: "Total", tipo: "inteiro" }, { titulo: "Realizadas", tipo: "inteiro" }, { titulo: "Pendentes no prazo", tipo: "inteiro" },
            { titulo: "Em atraso", tipo: "inteiro" }, { titulo: "Atraso > 60 dias", tipo: "inteiro" }, { titulo: "% realizadas", tipo: "pct" }],
          linhas: [...porSubsede.entries()].sort((a, b) => b[1].atrasadas - a[1].atrasadas || a[0].localeCompare(b[0], "pt-BR"))
            .map(([k, x]) => [k, x.total, x.realizadas, x.pendentes, x.atrasadas, x.mais60, x.total ? x.realizadas / x.total : null]) },
        { nome: "Substituições", titulo: `Substituições — ${rows.length.toLocaleString("pt-BR")} registro(s) · ${filtro}`,
          colunas: [{ titulo: "Subsede" }, { titulo: "Jovem" }, { titulo: "Empresa" }, { titulo: "Angariador" }, { titulo: "Motivo" }, { titulo: "Fechamento" },
            { titulo: "Dias em aberto", tipo: "inteiro" }, { titulo: "Situação" }, { titulo: "Prioridade" }, { titulo: "Jovem substituto" }],
          linhas: rows.map(r => [r.subsede, r.jovem, r.empresa, r.angariador, r.motivo, fechamento(r), r._dias, situacaoSubstituicao(r), r._prioridade, r.jovem_substituto]) }
      ]);
    }

    function atualizarPaginacaoSubstituicoes(total, primeiro, ultimo, totalPaginas) {
      const info = $("sub-paginacao-info");
      const anterior = $("sub-pagina-anterior");
      const proxima = $("sub-pagina-proxima");
      const container = $("sub-paginacao");

      if (info) {
        info.textContent = total
          ? `Exibindo ${primeiro}–${ultimo} de ${total.toLocaleString("pt-BR")} registros · Página ${subPaginaAtual} de ${totalPaginas}`
          : "Nenhum registro para exibir.";
      }

      if (anterior) anterior.disabled = subPaginaAtual <= 1;
      if (proxima) proxima.disabled = subPaginaAtual >= totalPaginas || total === 0;
      if (container) container.hidden = false;
    }

    // ==================================================
    // EaD — ACESSO E INTERFACE
    // ==================================================

    function dashboardEhEaD(d) {
      const nome = normalize(d?.name);
      const id = normalize(d?.id);
      return nome.includes("analise geografica ead") ||
        nome.includes("analise geografica") ||
        id === "analise_geografica_ead" ||
        id === "analise-geografica-ead" ||
        id === "bi_ead" ||
        id === "bi-ead";
    }

    // ============================================================
    // CONTATOS DA EQUIPE (organograma). Para mudar alguém, edite esta lista.
    // A foto fica na pasta "equipe" do site (se faltar, aparecem as iniciais).
    // ============================================================
    const EQUIPE_CONTATOS = [
      { area: "Captação", descricao: "Novas empresas, vagas e captação de jovens", pessoas: [
        { nome: "Flávia Miranda", cargo: "Coordenadora de Captação", telefone: "41 9759-0703", email: "flavia.miranda@gerar.org.br", foto: "equipe/flavia-miranda.jpg", lider: true },
        { nome: "Tábita Mariano", cargo: "Administrativo Captação", telefone: "41 9803-3940", email: "admcaptacao@gerar.org.br", emailSetor: true, foto: "equipe/tabita-mariano.jpg" },
        { nome: "Sarah Oliveira", cargo: "Administrativo Captação", telefone: "41 9700-4095", email: "admcaptacao@gerar.org.br", emailSetor: true, foto: "equipe/sarah-oliveira.jpg" },
        { nome: "Gabriel Bastos", cargo: "Administrativo Captação · Site", telefone: "41 9798-0235", email: "gabriel.bastos@gerar.org.br", foto: "equipe/gabriel-bastos.jpg" }
      ] },
      { area: "Relacionamento", descricao: "Atendimento e acompanhamento dos parceiros", pessoas: [
        { nome: "Jordana Machado", cargo: "Relacionamento / Atendimento", telefone: "41 8901-6397", email: "jordana.santos@gerar.org.br", foto: "equipe/jordana-machado.jpg" }
      ] },
      { area: "Contratos", descricao: "Contratos do Aprendiz", pessoas: [
        { nome: "Letícia Luz", cargo: "Contratos Aprendiz", telefone: "41 9699-0156", email: "leticia.luz@gerar.org.br", foto: "equipe/leticia-luz.jpg" }
      ] }
    ];
    let contatosMontados = false;

    function configurarContatos(permitido) {
      const section = $("contatos-section"), nav = $("contatos-nav-link");
      if (!section || !nav) return;
      section.hidden = !permitido;
      nav.hidden = !permitido;
      if (permitido && !contatosMontados) { contatosMontados = true; montarContatos(); }
    }

    // Lê a lista da tabela equipe_contatos (editável na Administração). Se ainda não existir, usa a lista fixa acima.
    async function carregarEquipe() {
      try {
        const { data, error } = await sb.from("equipe_contatos").select("*").eq("ativo", true).order("ordem").order("nome");
        if (error) throw error;
        if (!data?.length) return EQUIPE_CONTATOS;
        const areas = new Map();
        data.forEach(r => {
          const nome = (r.area || "Equipe").trim();
          if (!areas.has(nome)) areas.set(nome, { area: nome, descricao: "", pessoas: [] });
          const a = areas.get(nome);
          if (!a.descricao && r.area_descricao) a.descricao = r.area_descricao;
          a.pessoas.push({ nome: r.nome, cargo: r.cargo || "", telefone: r.telefone || "", email: r.email || "", emailSetor: r.email_setor, foto: r.foto_url || "", lider: r.lider });
        });
        return [...areas.values()];
      } catch {
        return EQUIPE_CONTATOS;
      }
    }
    window.recarregarContatos = () => { if (contatosMontados) montarContatos(); };

    let equipeAtual = EQUIPE_CONTATOS, contatosEventos = false;
    async function montarContatos() {
      equipeAtual = await carregarEquipe();
      const EQUIPE = equipeAtual;
      const iniciais = nome => nome.split(" ").filter(Boolean).map(p => p[0]).slice(0, 2).join("").toUpperCase();
      const foto = (p, classe) => `<span class="ct-foto ${classe || ""}" data-iniciais="${escaparHTML(iniciais(p.nome))}">
        ${p.foto ? `<img src="${escaparHTML(p.foto)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span>`;
      const cartao = (p, ai, pi) => `<button type="button" class="ct-pessoa ${p.lider ? "ct-lider" : ""}" data-ct="${ai}-${pi}">
        ${foto(p)}<strong>${escaparHTML(p.nome)}</strong><small>${escaparHTML(p.cargo)}</small><span class="ct-ver">Ver contato</span></button>`;
      $("ct-organograma").innerHTML = EQUIPE.map((a, ai) => {
        const lider = a.pessoas.findIndex(p => p.lider);
        const time = a.pessoas.map((p, pi) => [p, pi]).filter(([, pi]) => pi !== lider);
        return `<article class="ct-area ${time.length >= 3 ? "ct-area-larga" : ""}">
          <header><h3>${escaparHTML(a.area)}</h3>${a.descricao ? `<p>${escaparHTML(a.descricao)}</p>` : ""}</header>
          ${lider >= 0 ? `<div class="ct-nivel ct-nivel-topo">${cartao(a.pessoas[lider], ai, lider)}</div>` : ""}
          ${time.length ? `<div class="ct-nivel ${lider >= 0 ? "ct-com-lider" : ""}">${time.map(([p, pi]) => cartao(p, ai, pi)).join("")}</div>` : ""}
        </article>`;
      }).join("");

      const modal = $("ct-modal");
      if (contatosEventos) return;
      contatosEventos = true;
      $("ct-organograma").addEventListener("click", e => {
        const b = e.target.closest("[data-ct]");
        if (!b) return;
        const [ai, pi] = b.dataset.ct.split("-").map(Number), a = equipeAtual[ai], p = a.pessoas[pi];
        const digitos = p.telefone.replace(/\D/g, ""), assunto = encodeURIComponent("Contato pelo Portal BI GERAR");
        $("ct-modal-conteudo").innerHTML = `
          ${foto(p, "ct-foto-grande")}
          <h3 id="ct-modal-nome">${escaparHTML(p.nome)}</h3>
          <p class="ct-modal-cargo">${escaparHTML(p.cargo)}</p>
          <p class="ct-modal-area">${escaparHTML(a.area)}${a.descricao ? ` · ${escaparHTML(a.descricao)}` : ""}</p>
          <dl class="ct-dados">
            ${p.telefone ? `<div><dt>Telefone</dt><dd>${escaparHTML(p.telefone)}</dd></div>` : ""}
            ${p.email ? `<div><dt>E-mail${p.emailSetor ? " do setor" : ""}</dt><dd>${escaparHTML(p.email)}</dd></div>` : ""}
          </dl>
          <div class="ct-acoes">
            ${digitos ? `<a class="ct-botao ct-whats" href="https://wa.me/55${digitos}" target="_blank" rel="noopener">WhatsApp</a>
            <a class="ct-botao" href="tel:+55${digitos}">Ligar</a>` : ""}
            ${p.email ? `<a class="ct-botao" href="mailto:${escaparHTML(p.email)}?subject=${assunto}">Enviar e-mail</a>
            <button type="button" class="ct-botao" data-ct-copiar="${escaparHTML(p.email)}">Copiar e-mail</button>` : ""}
          </div>`;
        if (typeof modal.showModal === "function") modal.showModal(); else modal.setAttribute("open", "");
      });
      $("ct-modal-conteudo").addEventListener("click", async e => {
        const b = e.target.closest("[data-ct-copiar]");
        if (!b) return;
        try { await navigator.clipboard.writeText(b.dataset.ctCopiar); b.textContent = "Copiado!"; } catch { b.textContent = b.dataset.ctCopiar; }
      });
      const fechar = () => { if (typeof modal.close === "function") modal.close(); else modal.removeAttribute("open"); };
      $("ct-fechar").addEventListener("click", fechar);
      modal.addEventListener("click", e => { if (e.target === modal) fechar(); });
    }

    function configurarAcessoEaD() {
      const section = $("ead-section");
      const nav = $("ead-nav-link");
      if (!section || !nav) return;

      const allowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("ead")) ||
        (!["supervisor", "consultor"].includes(currentProfile?.role) && allDashboards.some(dashboardEhEaD));
      section.hidden = !allowed;
      nav.hidden = !allowed;
      // Contatos da equipe: só admin e quem tiver o "Contatos GERAR" liberado na Administração.
      if (currentProfile?.role === "admin") configurarContatos(true);
      else if (currentUser?.id && !ehConsultor()) {
        sb.from("contatos_acessos").select("user_id").eq("user_id", currentUser.id).maybeSingle()
          .then(r => configurarContatos(!!r.data)).catch(() => configurarContatos(false));
      } else configurarContatos(false);

      if (allowed && !eadInicializado) {
        eadInicializado = true;
        prepararInterfaceEaD();
        carregarAnaliseEaD().catch(error => mostrarMensagemEaD(friendlyError(error), "error"));
      }
    }

    // Administrador: calcula a distância por rodovia (Edge Function ead-rodovia), em partes, até terminar.
    let eadRodoviaRodando = false;
    async function eadRodoviaStatus() {
      const box = $("ead-rodovia-admin");
      if (!box || currentProfile?.role !== "admin") return;
      box.hidden = false;
      try {
        const { data, error } = await sb.functions.invoke("ead-rodovia", { body: { acao: "status" } });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);
        $("ead-rodovia-status").textContent = `${data.calculados.toLocaleString("pt-BR")} de ${data.total.toLocaleString("pt-BR")} municípios calculados` +
          (data.pendentes ? ` · ${data.pendentes.toLocaleString("pt-BR")} pendentes` : " · tudo calculado") +
          (data.sem_rota ? ` · ${data.sem_rota} sem rota (ficam em linha reta)` : "") +
          (data.sem_coordenadas ? ` · ${data.sem_coordenadas} sem coordenadas` : "");
      } catch (error) {
        $("ead-rodovia-status").textContent = /Failed to send|not found|404/i.test(error?.message || "")
          ? "A função ead-rodovia ainda não foi publicada no Supabase."
          : `Não foi possível verificar: ${friendlyError(error)}`;
      }
    }
    async function eadRodoviaCalcular(recalcular) {
      if (eadRodoviaRodando) return;
      if (recalcular && !window.confirm("Recalcular a distância por rodovia de todos os municípios? Pode levar alguns minutos.")) return;
      eadRodoviaRodando = true;
      const botoes = [$("ead-rodovia-calcular"), $("ead-rodovia-recalcular")];
      botoes.forEach(b => { if (b) b.disabled = true; });
      const rodada = new Date().toISOString();
      let total = 0;
      try {
        for (let volta = 0; volta < 200; volta++) {
          $("ead-rodovia-status").textContent = `Calculando por rodovia… ${total.toLocaleString("pt-BR")} município(s) feitos. Não feche esta página.`;
          const { data, error } = await sb.functions.invoke("ead-rodovia", { body: { acao: "calcular", recalcular, rodada } });
          if (error) throw error;
          if (data?.error) throw new Error(data.error);
          total += data.processados || 0;
          if (data.aviso) { $("ead-rodovia-status").textContent = `${data.aviso} (${total} feitos; clique de novo depois para continuar)`; return; }
          if (!data.restantes) break;
        }
        await eadRodoviaStatus();
        showMessage("ead-message", "Distâncias por rodovia atualizadas. Atualizando a tela…", "success");
        await carregarAnaliseEaD();
      } catch (error) {
        $("ead-rodovia-status").textContent = `Erro: ${friendlyError(error)}`;
      } finally {
        eadRodoviaRodando = false;
        botoes.forEach(b => { if (b) b.disabled = false; });
      }
    }

    function prepararInterfaceEaD() {
      if (EAD_RODOVIA_ATIVA && currentProfile?.role === "admin" && $("ead-rodovia-calcular") && !$("ead-rodovia-calcular").dataset.pronto) {
        $("ead-rodovia-calcular").dataset.pronto = "1";
        $("ead-rodovia-calcular").addEventListener("click", () => eadRodoviaCalcular(false));
        $("ead-rodovia-recalcular").addEventListener("click", () => eadRodoviaCalcular(true));
        eadRodoviaStatus();
      }
      if ($("ead-atualizar")) {
        $("ead-atualizar").addEventListener("click", async () => {
          const button = $("ead-atualizar");
          setLoading(button, true, "Atualizando...");
          try {
            await carregarAnaliseEaD();
          } catch (error) {
            mostrarMensagemEaD(friendlyError(error), "error");
          } finally {
            setLoading(button, false);
          }
        });
      }

      if ($("ead-filtro-fonte")) {
        $("ead-filtro-fonte").addEventListener("change", () => {
          eadPaginaAtual = 1;
          renderizarAnaliseEaD();
        });
      }

      if ($("ead-filtro-curso-presencial")) {
        $("ead-filtro-curso-presencial").addEventListener("input", event => {
          presencialRenderizarBuscaCurso(event.target.value);
        });
      }

      ["ead-filtro-uf", "ead-filtro-distancia", "ead-filtro-potencial", "ead-filtro-subsede-presencial", "ead-filtro-situacao-presencial"].forEach(id => {
        if ($(id)) $(id).addEventListener("change", () => {
          eadPaginaAtual = 1;
          renderizarAnaliseEaD();
        });
      });

      if ($("ead-filtro-municipio")) {
        $("ead-filtro-municipio").addEventListener("input", () => {
          eadPaginaAtual = 1;
          renderizarAnaliseEaD();
        });
      }

      if ($("ead-pagina-anterior")) {
        $("ead-pagina-anterior").addEventListener("click", () => {
          if (eadPaginaAtual > 1) {
            eadPaginaAtual--;
            renderizarAnaliseEaD();
          }
        });
      }

      if ($("ead-pagina-proxima")) {
        $("ead-pagina-proxima").addEventListener("click", () => {
          const totalPaginas = Math.max(1, Math.ceil(obterRegistrosEaDFiltrados().length / EAD_PAGE_SIZE));
          if (eadPaginaAtual < totalPaginas) {
            eadPaginaAtual++;
            renderizarAnaliseEaD();
          }
        });
      }
    }

    function mostrarMensagemEaD(message, type = "success") {
      const el = $("ead-message");
      if (!el) return;
      el.textContent = message;
      el.className = type === "error" ? "message-error" : "message-success";
    }

    async function carregarAnaliseEaD() {
      if (!sb || !currentUser || !currentProfile) return;
      mostrarMensagemEaD("Carregando análise geográfica EaD...");

      const registros = [];
      const pageSize = 1000;
      let offset = 0;

      while (true) {
        const { data, error } = await sb.from(EAD_TABLE)
          .select(EAD_FIELDS.join(","))
          .order("municipio")
          .range(offset, offset + pageSize - 1);

        if (error) throw error;

        const pagina = data || [];
        registros.push(...pagina);

        if (pagina.length < pageSize) break;
        offset += pageSize;
      }

      // A Análise Geográfica EaD é um módulo de consulta institucional:
      // quando o administrador libera o módulo, o usuário autorizado visualiza
      // todas as subsedes. A restrição regional de supervisor não se aplica aqui.
      eadRegistros = registros;
      await eadAplicarRodovia(eadRegistros);
      // Carrega também as unidades presenciais, agrupadas visualmente por endereço/unidade.
      // Os dados permanecem separados da tabela EaD para não misturar indicadores municipais.
      const presencialRows = [];
      let presencialOffset = 0;
      const presencialPageSize = 1000;
      while (true) {
        const { data: pData, error: pError } = await sb.from(PRESENCIAL_GEO_TABLE)
          .select("*")
          .range(presencialOffset, presencialOffset + presencialPageSize - 1);
        if (pError) {
          presencialGeoRegistros = [];
          console.error("Erro ao carregar unidades presenciais:", pError);
          mostrarMensagemEaD(
            `Dados EaD carregados, mas não foi possível carregar o Presencial: ${pError.message || "erro na consulta"}`,
            "error"
          );
          break;
        }
        const pPage = pData || [];
        presencialRows.push(...pPage);
        if (pPage.length < presencialPageSize) break;
        presencialOffset += presencialPageSize;
      }
      // O bloco Presencial da Análise Geográfica segue a mesma regra do EaD:
      // o acesso ao módulo libera a visualização de todas as subsedes.
      presencialGeoRegistros = presencialRows;

      // Documentos são carregados separadamente dos registros geográficos.
      // A ausência da tabela não interrompe o mapa nem os indicadores.
      await presencialCarregarProtocolos();
      await presencialCarregarStatusTurmas();

      eadPaginaAtual = 1;
      preencherFiltrosEaD();
      renderizarAnaliseEaD();

      mostrarMensagemEaD(`${eadRegistros.length.toLocaleString("pt-BR")} municípios carregados.`);
    }

    function preencherFiltrosEaD() {
      preencherSelectDinamico({
        id: "ead-filtro-uf",
        values: [...eadRegistros.map(r => r.uf), ...presencialGeoRegistros.map(r => r.uf)],
        placeholder: "Todas as UFs"
      });
      preencherSelectDinamico({ id: "ead-filtro-distancia", values: eadRegistros.map(r => r.classificacao_distancia), placeholder: "Todas as classificações de distância" });
      preencherSelectDinamico({ id: "ead-filtro-subsede-presencial", values: presencialGeoRegistros.map(r => r.subsede), placeholder: "Todas as subsedes" });
      preencherSelectDinamico({ id: "ead-filtro-potencial", values: eadRegistros.map(r => r.classificacao_potencial), placeholder: "Todas as classificações de potencial" });
    }

    function obterRegistrosEaDFiltrados() {
      const municipio = normalize($("ead-filtro-municipio")?.value || "");
      const uf = $("ead-filtro-uf")?.value || "";
      const distancia = $("ead-filtro-distancia")?.value || "";
      const potencial = $("ead-filtro-potencial")?.value || "";

      return eadRegistros.filter(r =>
        (!municipio || normalize(r.municipio).includes(municipio)) &&
        (!uf || String(r.uf || "") === uf) &&
        (!distancia || String(r.classificacao_distancia || "") === distancia) &&
        (!potencial || String(r.classificacao_potencial || "") === potencial)
      );
    }

    function obterRegistrosPresenciaisFiltrados() {
      const municipio = normalize($("ead-filtro-municipio")?.value || "");
      const uf = $("ead-filtro-uf")?.value || "";

      const subsedePres = $("ead-filtro-subsede-presencial")?.value || "";
      const situacao = $("ead-filtro-situacao-presencial")?.value || "";
      const ativa = row => row.unidade_ativa === true || normalize(row.situacao_unidade || "") === "ativa";
      return presencialGeoRegistros.filter(row =>
        (!municipio ||
          normalize(row.municipio).includes(municipio) ||
          normalize(row.nome_unidade).includes(municipio) ||
          normalize(row.subsede).includes(municipio)) &&
        (!uf || String(row.uf || "") === uf) &&
        (!subsedePres || String(row.subsede || "") === subsedePres) &&
        (situacao !== "ativas" || ativa(row)) &&
        (situacao !== "fechadas" || !ativa(row))
      );
    }

    // O mapa mantém todos os municípios da base EaD visíveis mesmo quando
    // a classificação de distância/potencial é usada para filtrar a tabela e os KPIs.
    // Município e UF continuam sendo respeitados como filtros geográficos.
    function obterRegistrosEaDParaMapa() {
      const municipio = normalize($("ead-filtro-municipio")?.value || "");
      const uf = $("ead-filtro-uf")?.value || "";
      return eadRegistros.filter(row =>
        (!municipio || normalize(row.municipio).includes(municipio)) &&
        (!uf || String(row.uf || "") === uf)
      );
    }

    // ==================================================
    // EaD — MAPA INTERATIVO
    // ==================================================

    let eadMapa = null;
    let eadMapaMarcadoresMunicipios = null;
    let eadMapaMarcadoresAtendimento = null;
    let eadMapaMarcadoresPresencial = null;
    let eadMapaCamadaSelecao = null;
    let eadMapaLinhaConexao = null;
    let eadMapaCarregamento = null;
    let eadMapaPreparado = false;
    let eadMapaUltimaSelecao = "";

    const EAD_RAIO_PROXIMIDADE_KM = 50;

    const EAD_MAPA_PONTOS = [
      ["SUBSEDE","Curitiba","PR","Curitiba",-25.432956,-49.271848],
      ["POLO","São José dos Pinhais","PR","Curitiba",-25.537702,-49.200082],
      ["POLO","Araucária","PR","Curitiba",-25.591645,-49.401940],
      ["POLO","Campo Largo","PR","Curitiba",-25.459491,-49.528841],
      ["POLO","Paranaguá","PR","Curitiba",-25.506842,-48.524733],
      ["SUBSEDE","Ponta Grossa","PR","Ponta Grossa",-25.092547,-50.161442],
      ["POLO","Carambeí","PR","Ponta Grossa",-24.950873,-50.113092],
      ["POLO","Castro","PR","Ponta Grossa",-24.795418,-50.002811],
      ["POLO","Palmeira","PR","Ponta Grossa",-25.418568,-50.003247],
      ["POLO","Porto Amazonas","PR","Ponta Grossa",-25.541573,-49.889721],
      ["SUBSEDE","Maringá","PR","Maringá",-23.422280,-51.939882],
      ["POLO","Cianorte","PR","Maringá",-23.653813,-52.609151],
      ["POLO","Campo Mourão","PR","Maringá",-24.041223,-52.381115],
      ["POLO","Jandaia do Sul","PR","Maringá",-23.601179,-51.643395],
      ["POLO","Ivatuba","PR","Maringá",-23.618274,-52.217669],
      ["SUBSEDE","Joinville","SC","Joinville",-26.304518,-48.849409],
      ["POLO","Rio Negrinho","SC","Joinville",-26.255325,-49.517295],
      ["POLO","São Bento do Sul","SC","Joinville",-26.249485,-49.386979],
      ["POLO","Jaraguá do Sul","SC","Joinville",-26.490484,-49.076299],
      ["POLO","Itapoá","SC","Joinville",-26.006048,-48.604168],
      ["POLO","Garuva","SC","Joinville",-26.022076,-48.849842],
      ["POLO","Araquari","SC","Joinville",-26.375952,-48.692707],
      ["POLO","Itajaí","SC","Joinville",-26.907426,-48.657023],
      ["POLO","Navegantes","SC","Joinville",-26.897439,-48.649183],
      ["POLO","Luiz Alves","SC","Joinville",-26.721111,-48.926047],
      ["SUBSEDE","Cascavel","PR","Cascavel",-24.953798,-53.459722],
      ["POLO","Foz do Iguaçu","PR","Cascavel",-25.542493,-54.587102],
      ["POLO","Toledo","PR","Cascavel",-24.732077,-53.741411],
      ["POLO","Palotina","PR","Cascavel",-24.279409,-53.838772],
      ["POLO","Assis Chateaubriand","PR","Cascavel",-24.408530,-53.521237],
      ["POLO","Umuarama","PR","Cascavel",-23.763950,-53.308460],
      ["POLO","Marechal Cândido Rondon","PR","Cascavel",-24.559255,-54.060008],
      ["POLO","Terra Roxa","PR","Cascavel",-24.167484,-54.098514],
      ["POLO","Maripá","PR","Cascavel",-24.417209,-53.833478],
      ["SUBSEDE","Florianópolis","SC","Florianópolis",-27.587796,-48.547638],
      ["POLO","São José","SC","Florianópolis",-27.590312,-48.616023],
      ["POLO","Criciúma","SC","Florianópolis",-28.673573,-49.365940],
      ["POLO","Tubarão","SC","Florianópolis",-28.480034,-49.005268],
      ["POLO","Palhoça","SC","Florianópolis",-27.647044,-48.670288],
      ["SUBSEDE","Londrina","PR","Londrina",-23.312156,-51.162773],
      ["POLO","Rolândia","PR","Londrina",-23.313592,-51.362781],
      ["SUBSEDE","Blumenau","SC","Blumenau",-26.916108,-49.057631],
      ["POLO","Brusque","SC","Blumenau",-27.098310,-48.915163],
      ["POLO","Gaspar","SC","Blumenau",-26.918369,-48.967707],
      ["POLO","Indaial","SC","Blumenau",-26.906256,-49.240140],
      ["POLO","Pomerode","SC","Blumenau",-26.744827,-49.174197],
      ["SUBSEDE","Guarapuava","PR","Guarapuava",-25.393592,-51.463431],
      ["POLO","Pato Branco","PR","Guarapuava",-26.229958,-52.677362],
      ["POLO","Francisco Beltrão","PR","Guarapuava",-26.078450,-53.056136]
    ];

    // ==================================================
    // PREPARAÇÃO DO MAPA
    // ==================================================

    function eadMapaPrepararElemento() {
      const section = $("ead-section");
      if (!section) return null;

      let painel = $("ead-mapa-painel");
      if (painel) return painel;

      painel = document.createElement("section");
      painel.id = "ead-mapa-painel";
      painel.className = "ead-mapa-painel";
      painel.style.cssText = [
        "margin:20px 0",
        "padding:20px",
        "border:1px solid #d8e5f3",
        "border-radius:16px",
        "background:#ffffff",
        "box-shadow:0 8px 24px rgba(20,65,110,.07)"
      ].join(";");

      const titulo = document.createElement("h3");
      titulo.textContent = "Mapa geográfico — EaD e Presencial";
      titulo.style.cssText = "margin:0 0 6px;font-size:20px;font-weight:700;color:#174a7e";

      const descricao = document.createElement("p");
      descricao.id = "ead-mapa-descricao";
      descricao.textContent = "Selecione um município para consultar cursos validados, protocolos e municípios próximos.";
      descricao.style.cssText = "margin:0 0 14px;color:#60758b;font-size:13px;line-height:1.6";

      const legenda = document.createElement("div");
      legenda.style.cssText = "display:flex;gap:16px;flex-wrap:wrap;margin:0 0 14px;font-size:12px;color:#334e68";
      legenda.innerHTML = [
        '<span><span style="color:#2474c7;font-size:16px">●</span> Município analisado</span>',
        '<span><span style="color:#16835b;font-size:16px">●</span> Subsede</span>',
        '<span><span style="color:#e58a22;font-size:16px">●</span> Polo</span>',
        '<span><span style="color:#159b83;font-size:16px">●</span> Município próximo com curso validado</span>',
        '<span><span style="color:#174a7e;font-size:16px">●</span> Município selecionado</span>'
      ].join("");

      const conteudo = document.createElement("div");
      conteudo.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr);gap:14px";

      const mapa = document.createElement("div");
      mapa.id = "ead-mapa-canvas";
      mapa.setAttribute("role", "application");
      mapa.setAttribute("aria-label", "Mapa interativo da análise geográfica EaD");
      mapa.style.cssText = "width:100%;height:480px;min-height:320px;border:1px solid #dce7f2;border-radius:12px;background:#eef5fb;z-index:1;overflow:hidden";

      const detalhes = document.createElement("aside");
      detalhes.id = "ead-mapa-detalhes";
      detalhes.style.cssText = [
        "padding:16px",
        "border:1px solid #dce7f2",
        "border-radius:12px",
        "background:#f7fbff",
        "color:#243b53",
        "min-height:80px"
      ].join(";");

      detalhes.innerHTML = `
        <h4 style="margin:0 0 8px;color:#174a7e;font-size:15px">Detalhes do município</h4>
        <p style="margin:0;color:#60758b;font-size:13px;line-height:1.6">
          Digite o nome de um município no filtro acima para localizá-lo no mapa.
        </p>
      `;

      const aviso = document.createElement("p");
      aviso.id = "ead-mapa-aviso";
      aviso.textContent = "Carregando mapa...";
      aviso.style.cssText = "font-size:12px;color:#60758b;margin:10px 0 0;line-height:1.5";

      conteudo.append(mapa, detalhes);
      painel.append(titulo, descricao, legenda, conteudo, aviso);

      const tabela = section.querySelector(".ead-tabela");
      if (tabela) section.insertBefore(painel, tabela);
      else section.appendChild(painel);

      if (!eadMapaPreparado) {
        const style = document.createElement("style");
        style.id = "ead-mapa-estilos";
        style.textContent = `
          #ead-mapa-painel .leaflet-container {
            font-family: Arial, sans-serif;
          }

          #ead-mapa-canvas .leaflet-popup-content {
            line-height: 1.5;
            color: #243b53;
          }

          #ead-mapa-canvas .ead-popup-titulo {
            font-weight: 700;
            font-size: 14px;
            color: #174a7e;
            margin-bottom: 7px;
          }

          #ead-mapa-canvas .ead-popup-linha {
            margin: 3px 0;
          }

          #ead-mapa-detalhes { line-height: 1.5; }

          #ead-mapa-detalhes .ead-detalhe-cabecalho {
            display:flex; justify-content:space-between; align-items:flex-start;
            flex-wrap:wrap; gap:10px; margin-bottom:14px;
          }
          #ead-mapa-detalhes .ead-detalhe-titulo {
            margin:0; color:#174a7e; font-size:19px; font-weight:800;
          }
          #ead-mapa-detalhes .ead-detalhe-endereco {
            margin:4px 0 0; color:#60758b; font-size:13px;
          }
          #ead-mapa-detalhes .ead-detalhe-grade {
            display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr));
            gap:10px; margin:14px 0 18px;
          }
          #ead-mapa-detalhes .ead-detalhe-item {
            background:#fff; border:1px solid #e0eaf4; border-radius:10px;
            padding:12px; min-width:0;
          }
          #ead-mapa-detalhes .ead-detalhe-label {
            display:block; font-size:11px; color:#60758b; margin-bottom:5px;
            text-transform:uppercase; letter-spacing:.04em; font-weight:700;
          }
          #ead-mapa-detalhes .ead-detalhe-valor {
            display:block; font-size:14px; font-weight:700; color:#174a7e;
            overflow-wrap:anywhere;
          }
          #ead-mapa-detalhes .ead-detalhe-secao {
            display:flex; justify-content:space-between; align-items:center;
            flex-wrap:wrap; gap:8px; margin:18px 0 10px;
          }
          #ead-mapa-detalhes .ead-detalhe-secao h5 {
            margin:0; color:#174a7e; font-size:15px;
          }
          #ead-mapa-detalhes .ead-detalhe-contador {
            color:#087963; background:#e7f8f3; border-radius:20px;
            padding:4px 10px; font-size:11px; font-weight:800;
          }
          #ead-mapa-detalhes .ead-curso-lista {
            display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr));
            gap:10px;
          }
          #ead-mapa-detalhes .ead-curso-card {
            background:#fff; border:1px solid #dce7f2; border-radius:10px;
            overflow:hidden; min-width:0;
          }
          #ead-mapa-detalhes .ead-curso-card[open] { border-color:#9bbbd8; }
          #ead-mapa-detalhes .ead-curso-resumo {
            display:flex; align-items:flex-start; justify-content:space-between;
            gap:10px; padding:12px; cursor:pointer; list-style:none;
          }
          #ead-mapa-detalhes .ead-curso-resumo::-webkit-details-marker { display:none; }
          #ead-mapa-detalhes .ead-curso-nome {
            color:#243b53; font-size:13px; font-weight:700; overflow-wrap:anywhere;
          }
          #ead-mapa-detalhes .ead-status {
            display:inline-flex; flex:0 0 auto; align-items:center;
            border-radius:20px; padding:4px 8px; font-size:10px;
            font-weight:800; white-space:nowrap;
          }
          #ead-mapa-detalhes .ead-status-aprovado { color:#08734f; background:#e5f7ef; }
          #ead-mapa-detalhes .ead-status-pendente { color:#9a5b00; background:#fff4dc; }
          #ead-mapa-detalhes .ead-status-outro { color:#526579; background:#edf2f7; }
          #ead-mapa-detalhes .ead-curso-dados {
            display:grid; grid-template-columns:repeat(auto-fit,minmax(145px,1fr));
            gap:8px; padding:0 12px 12px;
          }
          #ead-mapa-detalhes .ead-curso-dado {
            background:#f7faff; border-radius:7px; padding:8px;
            min-width:0; overflow-wrap:anywhere;
          }
          #ead-mapa-detalhes .ead-curso-dado small {
            display:block; color:#71849a; font-size:10px; font-weight:700;
            text-transform:uppercase; margin-bottom:3px;
          }
          #ead-mapa-detalhes .ead-curso-dado strong {
            display:block; color:#29445f; font-size:12px; font-weight:700;
          }

          #ead-mapa-detalhes .ead-detalhe-item {
            background: #fff;
            border: 1px solid #e0eaf4;
            border-radius: 9px;
            padding: 10px;
            min-width: 0;
          }

          #ead-mapa-detalhes .ead-detalhe-label {
            display: block;
            font-size: 11px;
            color: #60758b;
            margin-bottom: 5px;
          }

          #ead-mapa-detalhes .ead-detalhe-valor {
            display: block;
            font-size: 13px;
            font-weight: 700;
            color: #174a7e;
            overflow-wrap: anywhere;
          }

          #ead-mapa-painel .ead-mapa-botao {
            border: 1px solid #c6dbef;
            border-radius: 8px;
            background: #fff;
            color: #174a7e;
            padding: 8px 12px;
            font-weight: 600;
            cursor: pointer;
          }

          #ead-mapa-painel .ead-mapa-botao:hover {
            background: #eaf4ff;
          }

          #ead-mapa-detalhes .ead-proximo-item {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            flex-wrap: wrap;
            padding: 12px;
            margin-top: 9px;
            border: 1px solid #dce7f2;
            border-radius: 10px;
            background: #fff;
          }

          #ead-mapa-detalhes .ead-proximo-item strong {
            display: block;
            color: #174a7e;
            font-size: 13px;
          }

          #ead-mapa-detalhes .ead-proximo-item small {
            display: block;
            margin-top: 4px;
            color: #60758b;
            line-height: 1.5;
          }

          #ead-mapa-detalhes .ead-proximo-item button {
            border: 1px solid #159b83;
            border-radius: 8px;
            padding: 7px 10px;
            background: #e9faf6;
            color: #087963;
            font-weight: 700;
            cursor: pointer;
          }

          #ead-mapa-detalhes .ead-proximo-item button:hover {
            background: #d2f4eb;
          }

          @media (max-width: 600px) {
            #ead-mapa-canvas {
              height: 380px !important;
            }

            #ead-mapa-painel {
              padding: 12px !important;
            }
          }
        `;

        document.head.appendChild(style);
        eadMapaPreparado = true;
      }

      return painel;
    }

    function eadMapaCarregarLeaflet() {
      if (window.L) return Promise.resolve(window.L);
      if (eadMapaCarregamento) return eadMapaCarregamento;

      eadMapaCarregamento = new Promise((resolve, reject) => {
        const cssId = "ead-leaflet-css";
        const jsId = "ead-leaflet-js";

        if (!document.getElementById(cssId)) {
          const css = document.createElement("link");
          css.id = cssId;
          css.rel = "stylesheet";
          css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
          document.head.appendChild(css);
        }

        const existente = document.getElementById(jsId);

        if (existente) {
          if (window.L) return resolve(window.L);

          existente.addEventListener("load", () => {
            if (window.L) resolve(window.L);
            else reject(new Error("A biblioteca do mapa não ficou disponível."));
          }, { once: true });

          existente.addEventListener("error", () => {
            eadMapaCarregamento = null;
            reject(new Error("Não foi possível carregar a biblioteca do mapa."));
          }, { once: true });

          return;
        }

        const script = document.createElement("script");
        script.id = jsId;
        script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        script.async = true;

        script.onload = () => {
          if (window.L) resolve(window.L);
          else reject(new Error("A biblioteca Leaflet não foi inicializada."));
        };

        script.onerror = () => {
          eadMapaCarregamento = null;
          reject(new Error("Não foi possível carregar o mapa. Verifique sua conexão."));
        };

        document.head.appendChild(script);
      });

      return eadMapaCarregamento;
    }

    function eadMapaIcone(cor, selecionado = false) {
      const tamanho = selecionado ? 22 : 14;
      const borda = selecionado ? 4 : 2;

      return window.L.divIcon({
        className: "ead-mapa-icone",
        html: `
          <div style="
            width:${tamanho}px;
            height:${tamanho}px;
            border:${borda}px solid #ffffff;
            border-radius:50%;
            background:${cor};
            box-shadow:0 2px 9px rgba(15,45,75,.4);
            ${selecionado ? "outline:3px solid rgba(36,116,199,.22);" : ""}
          "></div>
        `,
        iconSize: [tamanho + borda * 2, tamanho + borda * 2],
        iconAnchor: [(tamanho + borda * 2) / 2, (tamanho + borda * 2) / 2],
        popupAnchor: [0, -(tamanho + borda * 2) / 2]
      });
    }

    function eadMapaPopupMunicipio(r) {
      const potencial = numeroSeguro(r.potencial_cota);
      const distanciaTexto = eadTextoDistancia(r, 1);

      const potencialTexto = potencial === null
        ? valorTexto(r.potencial_cota)
        : potencial.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

      const itens = [
        ["UF", valorTexto(r.uf)],
        ["Potencial de cota", potencialTexto],
        ["Ponto mais próximo", valorTexto(r.ponto_mais_proximo)],
        ["UF do ponto", valorTexto(r.uf_ponto)],
        ["Tipo do ponto", valorTexto(r.tipo_ponto)],
        ["Subsede responsável", valorTexto(r.subsede_responsavel)],
        [EAD_RODOVIA_ATIVA ? "Distância" : "Distância registrada", distanciaTexto],
        ["Classificação de distância", valorTexto(r.classificacao_distancia)],
        ["Classificação de potencial", valorTexto(r.classificacao_potencial)],
        ["Status do cálculo", valorTexto(r.status_calculo)]
      ];

      return `<div class="ead-popup-titulo">${escaparHTML(valorTexto(r.municipio))} - ${escaparHTML(valorTexto(r.uf))}</div>` +
        itens.map(([label, value]) =>
          `<div class="ead-popup-linha"><strong>${escaparHTML(label)}:</strong> ${escaparHTML(value)}</div>`
        ).join("") +
        `<div style="margin-top:7px;font-size:11px;color:#667085">A distância exibida é a que consta na base do sistema; não significa necessariamente distância por estrada.</div>`;
    }

    function escaparHTML(value) {
      return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      }[char]));
    }

    // ==================================================
    // EaD — CURSOS, PROTOCOLOS E DADOS DE DETALHES
    // ==================================================

    function eadConverterLista(valor) {
      if (Array.isArray(valor)) return valor;

      if (valor && typeof valor === "object") {
        return [valor];
      }

      if (typeof valor === "string" && valor.trim()) {
        try {
          const convertido = JSON.parse(valor);

          if (Array.isArray(convertido)) return convertido;
          if (convertido && typeof convertido === "object") return [convertido];

          return convertido ? [convertido] : [];
        } catch {
          return [valor.trim()];
        }
      }

      return [];
    }

    function eadRotuloCampo(campo) {
      const rotulos = {
        curso: "Curso",
        nome_curso: "Nome do curso",
        curso_nome: "Nome do curso",
        modalidade: "Modalidade",
        carga_horaria: "Carga horária",
        status: "Status",
        situacao: "Situação",
        protocolo: "Protocolo",
        numero_protocolo: "Número do protocolo",
        numero: "Número",
        portaria: "Portaria",
        cbo: "CBO",
        codigo_cbo: "Código CBO",
        faixa_etaria: "Faixa etária",
        data_protocolo: "Data do protocolo",
        data_validacao: "Data da validação",
        data_validacao_curso: "Data da validação",
        data_aprovacao: "Data da aprovação",
        data_inicio_validade: "Início da validade",
        data_fim_validade: "Fim da validade",
        data_validade: "Validade",
        validade: "Validade",
        inicio_validade: "Início da validade",
        fim_validade: "Fim da validade",
        observacao: "Observação",
        observacao_protocolo: "Observação do protocolo",
        municipio: "Município",
        uf: "UF"
      };

      const chave = String(campo ?? "");
      const chaveNormalizada = normalize(chave).replace(/[\s-]+/g, "_");

      if (rotulos[chaveNormalizada]) return rotulos[chaveNormalizada];

      return chave
        .replace(/_/g, " ")
        .replace(/\b\w/g, letra => letra.toUpperCase());
    }

    function eadFormatarValorDetalhe(campo, valor) {
      if (valor === null || valor === undefined || valor === "") {
        return "Não informado";
      }

      if (typeof valor === "boolean") {
        return valor ? "Sim" : "Não";
      }

      if (Array.isArray(valor)) {
        return valor
          .map(item => eadFormatarValorDetalhe(campo, item))
          .filter(Boolean)
          .join(", ") || "Não informado";
      }

      if (typeof valor === "object") {
        return Object.entries(valor)
          .map(([chave, conteudo]) =>
            `${eadRotuloCampo(chave)}: ${eadFormatarValorDetalhe(chave, conteudo)}`
          )
          .join(" · ") || "Não informado";
      }

      const texto = String(valor).trim();
      if (!texto) return "Não informado";

      const campoNormalizado = normalize(campo);
      const pareceData =
        campoNormalizado.includes("data") ||
        campoNormalizado.includes("validade") ||
        campoNormalizado.includes("inicio") ||
        campoNormalizado.includes("fim");

      if (pareceData && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(texto)) {
        const partes = texto.slice(0, 10).split("-");

        if (partes.length === 3) {
          return `${partes[2]}/${partes[1]}/${partes[0]}`;
        }
      }

      return texto;
    }

    function eadRegistroTemInformacao(registro) {
      if (registro === null || registro === undefined) return false;

      if (typeof registro !== "object") {
        return String(registro).trim() !== "";
      }

      return Object.values(registro).some(valor => {
        if (valor === null || valor === undefined) return false;
        if (typeof valor === "string" && !valor.trim()) return false;
        if (Array.isArray(valor)) return valor.length > 0;
        return true;
      });
    }

    function eadHtmlCartoesInformacoes(registro) {
      if (registro === null || registro === undefined) return "";

      if (typeof registro !== "object") {
        return `
          <div class="ead-detalhe-item">
            <span class="ead-detalhe-valor">
              ${escaparHTML(eadFormatarValorDetalhe("", registro))}
            </span>
          </div>
        `;
      }

      return Object.entries(registro)
        .filter(([, valor]) =>
          valor !== null &&
          valor !== undefined &&
          valor !== "" &&
          !(Array.isArray(valor) && valor.length === 0)
        )
        .map(([campo, valor]) => `
          <div class="ead-detalhe-item">
            <span class="ead-detalhe-label">${escaparHTML(eadRotuloCampo(campo))}</span>
            <span class="ead-detalhe-valor">${escaparHTML(eadFormatarValorDetalhe(campo, valor))}</span>
          </div>
        `)
        .join("");
    }

    function protocoloRegistroKey(row) {
      return String(row?._protocolo_key || row?.id || "");
    }

    function protocoloOrigem(row) {
      return row?._document_origin === "ead" ? "ead" : "presencial";
    }

    function presencialDocumentoDoRegistro(row) {
      const chave = protocoloRegistroKey(row);
      const exato = chave ? presencialProtocolosCache.get(chave) : null;
      if (exato?.storage_path) return exato;

      const municipio = normalize(row?.municipio);
      const uf = normalize(row?.uf);
      const curso = normalize(row?.curso || row?.nome_curso || row?.curso_nome);
      const protocolo = normalize(row?.protocolo || row?.numero_protocolo || row?.numero);
      if (!municipio || !uf) return null;

      // Considera documentos das origens presencial e ead.
      const documentosDisponiveis = [...new Map(
        Array.from(presencialProtocolosCache.values())
          .filter(doc => doc?.storage_path &&
            normalize(doc.municipio) === municipio &&
            normalize(doc.uf) === uf)
          .map(doc => [String(doc.id || doc.registro_id || doc.storage_path), doc])
      ).values()];

      // O número do protocolo é o identificador mais forte: se existir nos
      // dois lados, ele precisa coincidir. Isso evita associar PDFs de cursos
      // diferentes apenas porque o nome é parecido.
      if (protocolo) {
        const porProtocolo = documentosDisponiveis.find(doc =>
          normalize(doc.protocolo) === protocolo
        );
        if (porProtocolo) return porProtocolo;
      }

      // Quando um dos lados não possui número de protocolo, usa curso exato
      // + município + UF como alternativa. Não faz correspondência aproximada.
      if (!curso) return null;
      return documentosDisponiveis.find(doc => {
        const protocoloDoc = normalize(doc.protocolo);
        if (protocolo && protocoloDoc && protocolo !== protocoloDoc) return false;
        return normalize(doc.curso) === curso;
      }) || null;
    }

    function eadChaveDocumento(registro, municipio, uf, indice) {
      const valor = campo => String(registro && typeof registro === "object" ? (registro[campo] ?? "") : "").trim();
      const curso = valor("curso") || valor("nome_curso") || valor("curso_nome") || (typeof registro === "string" ? registro : "Curso");
      const protocolo = valor("protocolo") || valor("numero_protocolo") || valor("numero");
      // Chave determinística: não depende da posição do item na lista.
      const base = [normalize(municipio), normalize(uf), normalize(curso), normalize(protocolo)].join("|");
      return `ead:${base}`;
    }

    let eadMunicipioContexto = "";
    let eadUfContexto = "";
    let eadSubsedeContexto = "";

    function eadHtmlSecaoRegistros(titulo, registros, tipo) {
      const listaOriginal = eadConverterLista(registros).filter(eadRegistroTemInformacao);
      const vistos = new Set();

      const lista = listaOriginal.filter(registro => {
        let chave;

        try {
          chave = JSON.stringify(registro);
        } catch {
          chave = String(registro);
        }

        if (vistos.has(chave)) return false;
        vistos.add(chave);
        return true;
      });

      const cards = lista.map((registro, indice) => {
        const numero = lista.length > 1 ? ` ${indice + 1}` : "";
        const registroDocumento = (tipo === "Curso" || normalize(tipo).includes("curso"))
          ? { ...(registro && typeof registro === "object" ? registro : { curso: String(registro) }),
              _protocolo_key: eadChaveDocumento(registro, eadMunicipioContexto, eadUfContexto, indice),
              _document_origin: "ead", municipio: eadMunicipioContexto, uf: eadUfContexto,
              subsede: eadSubsedeContexto }
          : null;
        const chaveDocumento = registroDocumento ? escaparHTML(registroDocumento._protocolo_key) : "";

        return `
          <article style="
            background:#ffffff;
            border:1px solid #dce7f2;
            border-radius:10px;
            padding:13px;
            margin-top:10px
          ">
            <h5 style="margin:0 0 10px;color:#174a7e;font-size:13px">
              ${escaparHTML(tipo)}${numero}
            </h5>
            ${normalize(tipo).includes("curso") && normalize(JSON.stringify(registro)).includes("producao") ? `
              <div class="ead-curso-flag-producao">
                Captação mínima: 15 jovens para abertura
              </div>
            ` : ""}
            <div class="ead-detalhe-grade">
              ${eadHtmlCartoesInformacoes(registro)}
            </div>
            ${registroDocumento ? `<div class="ead-presencial-protocolo-link ead-presencial-protocolo-acoes" data-ead-documento="${chaveDocumento}"></div>` : ""}
          </article>
        `;
      }).join("");

      return `
        <section style="margin-top:22px">
          <div style="
            display:flex;
            align-items:center;
            justify-content:space-between;
            gap:10px;
            flex-wrap:wrap;
            border-bottom:1px solid #dce7f2;
            padding-bottom:9px
          ">
            <h4 style="margin:0;color:#174a7e;font-size:15px">
              ${escaparHTML(titulo)}
            </h4>
            <span style="
              background:#eaf4ff;
              color:#174a7e;
              padding:5px 9px;
              border-radius:20px;
              font-size:12px;
              font-weight:700
            ">
              ${lista.length} ${lista.length === 1 ? "registro" : "registros"}
            </span>
          </div>

          ${cards || `
            <p style="margin:10px 0 0;color:#60758b;font-size:13px;line-height:1.6">
              Nenhum registro de ${escaparHTML(titulo.toLowerCase())}
              foi encontrado para este município.
            </p>
          `}
        </section>
      `;
    }

    // ==================================================
    // EaD — CÁLCULO DE PROXIMIDADE GEOGRÁFICA
    // ==================================================

    function eadMapaCoordenadasValidas(r) {
      const lat = numeroSeguro(r?.latitude_municipio);
      const lng = numeroSeguro(r?.longitude_municipio);

      return lat !== null && lng !== null &&
        lat >= -90 && lat <= 90 &&
        lng >= -180 && lng <= 180 &&
        !(lat === 0 && lng === 0);
    }

    function eadDistanciaGeograficaKm(a, b) {
      if (!eadMapaCoordenadasValidas(a) || !eadMapaCoordenadasValidas(b)) {
        return null;
      }

      const lat1 = numeroSeguro(a.latitude_municipio) * Math.PI / 180;
      const lat2 = numeroSeguro(b.latitude_municipio) * Math.PI / 180;
      const deltaLat = lat2 - lat1;

      const lng1 = numeroSeguro(a.longitude_municipio) * Math.PI / 180;
      const lng2 = numeroSeguro(b.longitude_municipio) * Math.PI / 180;
      const deltaLng = lng2 - lng1;

      const h =
        Math.sin(deltaLat / 2) ** 2 +
        Math.cos(lat1) * Math.cos(lat2) *
        Math.sin(deltaLng / 2) ** 2;

      const arco = 2 * Math.atan2(
        Math.sqrt(Math.max(0, h)),
        Math.sqrt(Math.max(0, 1 - h))
      );

      return 6371 * arco;
    }

    function eadChaveMunicipio(r) {
      return `${normalize(r?.municipio)}|${normalize(r?.uf)}`;
    }

    function eadCursosValidados(r) {
      return eadConverterLista(r?.cursos_validados)
        .filter(eadRegistroTemInformacao);
    }

    function eadTemCursosValidados(r) {
      return eadCursosValidados(r).length > 0;
    }

    // ==================================================
    // EaD — DISTÂNCIA POR RODOVIA
    // A tabela ead_distancia_rodovia (Edge Function "ead-rodovia") guarda a distância de carro
    // até a unidade mais próxima pela estrada. Quando existe, ela substitui a linha reta em tudo:
    // classificação até/acima de 70 km, resumo, filtros, tabela, mapa e municípios próximos.
    // ==================================================
    // Distância e rota por rodovia: DESLIGADAS por enquanto. Para ligar, troque para true
    // (precisa do rodovia.sql, da Edge Function ead-rodovia e do secret ORS_API_KEY).
    const EAD_RODOVIA_ATIVA = false;
    let eadRodoviaInfo = { total: 0, comRodovia: 0 };
    const eadProximosRodovia = new Map(); // chave do município -> { destino: { km, min } } | null (falhou)
    const eadProximosPedindo = new Set();
    let eadDetalheAtual = "";

    function eadFormatarTempo(min) {
      const m = numeroSeguro(min);
      if (m === null) return "";
      if (m < 60) return `${Math.round(m)} min`;
      const h = Math.floor(m / 60), r = Math.round(m % 60);
      return r ? `${h}h${String(r).padStart(2, "0")}` : `${h}h`;
    }

    async function eadAplicarRodovia(registros) {
      if (!EAD_RODOVIA_ATIVA) return;
      // Rótulos de classificação já usados na base (para os filtros continuarem iguais).
      let rotuloAte = "", rotuloAcima = "";
      registros.forEach(r => {
        const c = String(r.classificacao_distancia || ""), d = numeroSeguro(r.distancia_km);
        if (!c || d === null) return;
        if (d <= 70 && !rotuloAte) rotuloAte = c;
        if (d > 70 && !rotuloAcima) rotuloAcima = c;
      });
      rotuloAte = rotuloAte || "Até 70 km — avaliação normal";
      rotuloAcima = rotuloAcima || "Acima de 70 km";
      let linhas = [];
      try {
        for (let de = 0; ; de += 1000) {
          const { data, error } = await sb.from("ead_distancia_rodovia").select("*").range(de, de + 999);
          if (error) throw error;
          linhas.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
      } catch (_) { linhas = []; } // ainda não instalado: segue com a linha reta
      const porChave = new Map(linhas.map(l => [l.chave, l]));
      let com = 0;
      registros.forEach(r => {
        r.distancia_reta_km = r.distancia_reta_km ?? r.distancia_km;
        const l = porChave.get(eadChaveMunicipio(r));
        if (!l || l.status !== "ok" || numeroSeguro(l.distancia_km) === null) { r.distancia_tipo = "reta"; return; }
        com++;
        r.distancia_tipo = "rodovia";
        r.distancia_km = numeroSeguro(l.distancia_km);
        r.tempo_rodovia_min = numeroSeguro(l.tempo_min);
        r.ponto_mais_proximo = l.ponto || r.ponto_mais_proximo;
        r.uf_ponto = l.ponto_uf || r.uf_ponto;
        r.tipo_ponto = l.ponto_tipo || r.tipo_ponto;
        r.ponto_latitude = numeroSeguro(l.ponto_latitude);
        r.ponto_longitude = numeroSeguro(l.ponto_longitude);
        r.classificacao_distancia = r.distancia_km <= 70 ? rotuloAte : rotuloAcima;
      });
      eadRodoviaInfo = { total: registros.length, comRodovia: com };
    }

    function eadTextoDistancia(r, casas = 1) {
      const d = numeroSeguro(r?.distancia_km);
      if (d === null) return "Não informada";
      if (!EAD_RODOVIA_ATIVA) return `${d.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} km`;
      const km = `${d.toLocaleString("pt-BR", { maximumFractionDigits: casas })} km`;
      if (r.distancia_tipo !== "rodovia") return `${km} (linha reta)`;
      const t = eadFormatarTempo(r.tempo_rodovia_min);
      return `${km} por rodovia${t ? ` (${t})` : ""}`;
    }

    function eadLinkRota(r) {
      if (!EAD_RODOVIA_ATIVA) return "";
      const oLat = numeroSeguro(r?.latitude_municipio), oLng = numeroSeguro(r?.longitude_municipio);
      let dLat = numeroSeguro(r?.ponto_latitude), dLng = numeroSeguro(r?.ponto_longitude);
      if (dLat === null || dLng === null) {
        const p = typeof eadMapaEncontrarPonto === "function" ? eadMapaEncontrarPonto(r) : null;
        if (p) { dLat = p[4]; dLng = p[5]; }
      }
      if (oLat === null || oLng === null || dLat === null || dLng === null) return "";
      return `https://www.google.com/maps/dir/?api=1&origin=${oLat},${oLng}&destination=${dLat},${dLng}&travelmode=driving`;
    }

    // Pede (uma vez) a distância por rodovia até os vizinhos e redesenha o painel quando chegar.
    function eadPedirProximosRodovia(selecionado, candidatos) {
      const k = eadChaveMunicipio(selecionado);
      if (!EAD_RODOVIA_ATIVA || eadProximosRodovia.has(k) || eadProximosPedindo.has(k) || !candidatos.length || !sb?.functions) return;
      eadProximosPedindo.add(k);
      sb.functions.invoke("ead-rodovia", { body: {
        acao: "proximos",
        origem: { municipio: selecionado.municipio, uf: selecionado.uf, lat: numeroSeguro(selecionado.latitude_municipio), lng: numeroSeguro(selecionado.longitude_municipio) },
        destinos: candidatos.map(c => ({ municipio: c.registro.municipio, uf: c.registro.uf, lat: numeroSeguro(c.registro.latitude_municipio), lng: numeroSeguro(c.registro.longitude_municipio) }))
      } }).then(({ data, error }) => {
        const ok = !error && data?.distancias && Object.keys(data.distancias).length;
        eadProximosRodovia.set(k, ok ? data.distancias : null);
      }).catch(() => eadProximosRodovia.set(k, null)).finally(() => {
        eadProximosPedindo.delete(k);
        if (eadDetalheAtual === k && typeof eadMapaRenderizarDetalhes === "function") eadMapaRenderizarDetalhes(selecionado);
      });
    }

    // Rota de carro desenhada no mapa do portal (Edge Function ead-rodovia, ação "rota").
    const eadRotasCache = new Map();
    let eadMapaCamadaRota = null, eadRotaAtual = null;
    function eadMapaDesenharRota(r, origem, destino) {
      if (!EAD_RODOVIA_ATIVA || !window.L || !eadMapa || !sb?.functions) return;
      const chaveSel = eadChaveMunicipio(r), k = [...origem, ...destino].map(v => Number(v).toFixed(4)).join(";");
      const desenhar = rota => {
        if (eadMapaUltimaSelecao !== chaveSel || !rota?.pontos?.length) return;
        if (eadMapaCamadaRota) { eadMapa.removeLayer(eadMapaCamadaRota); eadMapaCamadaRota = null; }
        if (eadMapaLinhaConexao) { eadMapa.removeLayer(eadMapaLinhaConexao); eadMapaLinhaConexao = null; }
        const contorno = window.L.polyline(rota.pontos, { color: "#ffffff", weight: 8, opacity: 0.9, lineCap: "round", lineJoin: "round" });
        const linha = window.L.polyline(rota.pontos, { color: "#1f6fd1", weight: 5, opacity: 0.95, lineCap: "round", lineJoin: "round" });
        const resumo = [numeroSeguro(rota.distancia_km) !== null ? `${numeroSeguro(rota.distancia_km).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km` : "", eadFormatarTempo(rota.tempo_min)].filter(Boolean).join(" · ");
        linha.bindTooltip(`Rota de carro${resumo ? `: ${resumo}` : ""}`, { permanent: true, direction: "center", className: "ead-rota-rotulo" });
        eadMapaCamadaRota = window.L.layerGroup([contorno, linha]).addTo(eadMapa);
        eadRotaAtual = linha;
      };
      if (eadRotasCache.has(k)) { setTimeout(() => desenhar(eadRotasCache.get(k)), 0); return; }
      sb.functions.invoke("ead-rodovia", { body: { acao: "rota", origem: { lat: origem[0], lng: origem[1] }, destino: { lat: destino[0], lng: destino[1] } } })
        .then(({ data, error }) => { if (error || !data?.pontos?.length) return; eadRotasCache.set(k, data); desenhar(data); })
        .catch(() => {});
    }
    function eadMapaFocarRota() {
      const painel = $("ead-mapa-painel") || $("ead-mapa-canvas");
      painel?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (eadRotaAtual && eadMapa) setTimeout(() => eadMapa.fitBounds(eadRotaAtual.getBounds().pad(0.15), { animate: true }), 350);
    }

    function eadMapaObterMunicipiosProximos(selecionado) {
      const linhaReta = eadMapaObterMunicipiosProximosReta(selecionado);
      if (!selecionado) return linhaReta;
      const cache = eadProximosRodovia.get(eadChaveMunicipio(selecionado));
      if (!cache) return linhaReta;
      // Por rodovia: a estrada é sempre igual ou maior que a linha reta, então os candidatos já estão na lista.
      return linhaReta.map(item => {
        const d = cache[eadChaveMunicipio(item.registro)];
        return d && numeroSeguro(d.km) !== null
          ? { ...item, distanciaProximidadeKm: numeroSeguro(d.km), tempoMin: numeroSeguro(d.min), porRodovia: true }
          : null;
      }).filter(item => item && item.distanciaProximidadeKm <= EAD_RAIO_PROXIMIDADE_KM)
        .sort((a, b) => a.distanciaProximidadeKm - b.distanciaProximidadeKm);
    }

    function eadMapaObterMunicipiosProximosReta(selecionado) {
      if (!selecionado || !eadMapaCoordenadasValidas(selecionado)) {
        return [];
      }

      const chaveSelecionada = eadChaveMunicipio(selecionado);

      return eadRegistros
        .filter(r =>
          eadChaveMunicipio(r) !== chaveSelecionada &&
          eadMapaCoordenadasValidas(r) &&
          eadTemCursosValidados(r)
        )
        .map(r => ({
          registro: r,
          distanciaProximidadeKm: eadDistanciaGeograficaKm(selecionado, r)
        }))
        .filter(item =>
          item.distanciaProximidadeKm !== null &&
          item.distanciaProximidadeKm <= EAD_RAIO_PROXIMIDADE_KM
        )
        .sort((a, b) => a.distanciaProximidadeKm - b.distanciaProximidadeKm);
    }

    // ==================================================
    // EaD — PONTOS DE ATENDIMENTO
    // ==================================================

    function eadMapaAdicionarPontosAtendimento() {
      if (!eadMapa || !eadMapaMarcadoresAtendimento) return;

      eadMapaMarcadoresAtendimento.clearLayers();

      EAD_MAPA_PONTOS.forEach(p => {
        const [tipo, municipio, uf, subsede, lat, lng] = p;
        const cor = tipo === "SUBSEDE" ? "#16835b" : "#e58a22";

        const marcador = window.L.marker([lat, lng], {
          icon: eadMapaIcone(cor),
          title: `${tipo}: ${municipio} - ${uf}`
        });

        const cursosDoMunicipio = presencialRegistrosAprovados().filter(row =>
          normalize(row.municipio) === normalize(municipio) &&
          normalize(row.uf) === normalize(uf)
        );
        const cursosDaSubsede = cursosDoMunicipio.filter(row =>
          presencialSubsedeCompativel(row.subsede, subsede)
        );
        // Não amplia a consulta para todos os registros do município:
        // o ponto deve mostrar somente os cursos da subsede selecionada.
        const cursosMunicipio = cursosDaSubsede;
        const qtdCursos = cursosMunicipio.length;
        const acaoConsulta = qtdCursos
          ? `<button type="button" class="ead-presencial-popup-consultar" data-presencial-ponto-municipio="${escaparHTML(municipio)}" data-presencial-ponto-uf="${escaparHTML(uf)}" data-presencial-ponto-subsede="${escaparHTML(subsede)}">Consultar ${qtdCursos} curso(s) validado(s)</button>`
          : `<div class="ead-presencial-popup-sem-curso">Nenhum curso presencial aprovado cadastrado para este município.</div>`;

        marcador.bindPopup(
          `<div class="ead-popup-titulo">${escaparHTML(municipio)} - ${escaparHTML(uf)}</div>` +
          `<div class="ead-popup-linha"><strong>Tipo:</strong> ${escaparHTML(tipo)}</div>` +
          `<div class="ead-popup-linha"><strong>Subsede responsável:</strong> ${escaparHTML(subsede)}</div>` +
          `<div class="ead-popup-linha"><strong>Cursos presenciais aprovados:</strong> ${qtdCursos.toLocaleString("pt-BR")}</div>` +
          acaoConsulta +
          `<div style="font-size:11px;color:#667085;margin-top:7px">Coordenada aproximada do município; não representa necessariamente o endereço físico.</div>`
        );
        marcador.on("popupopen", evento => {
          const popupEl = evento.popup.getElement();
          const botao = popupEl?.querySelector("[data-presencial-ponto-municipio]");
          if (!botao || botao.dataset.eventoVinculado === "sim") return;
          botao.dataset.eventoVinculado = "sim";
          botao.addEventListener("click", () => {
            const cidade = botao.dataset.presencialPontoMunicipio;
            const estado = botao.dataset.presencialPontoUf;
            const responsavel = botao.dataset.presencialPontoSubsede;
            if (normalize(tipo) === "SUBSEDE") {
              presencialRenderizarListaMunicipiosSubsede(responsavel);
            } else {
              presencialRenderizarCursosDoMunicipio(cidade, estado, responsavel);
            }
            marcador.closePopup();
            $("ead-mapa-detalhes")?.scrollIntoView({ behavior: "smooth", block: "start" });
          });
        });

        marcador.addTo(eadMapaMarcadoresAtendimento);
      });
    }

    function eadMapaEncontrarPonto(r) {
      const nomePonto = normalize(r.ponto_mais_proximo);
      const ufPonto = normalize(r.uf_ponto);
      const subsede = normalize(r.subsede_responsavel);
      const tipoPonto = normalize(r.tipo_ponto);

      if (!nomePonto) return null;

      const candidatos = EAD_MAPA_PONTOS.filter(p => {
        const nome = normalize(p[1]);
        const uf = normalize(p[2]);
        const subsedePonto = normalize(p[3]);
        const tipo = normalize(p[0]);

        const nomeCompativel =
          nome === nomePonto ||
          nome.includes(nomePonto) ||
          nomePonto.includes(nome);

        const ufCompativel = !ufPonto || uf === ufPonto;
        const tipoCompativel = !tipoPonto || tipo.includes(tipoPonto) || tipoPonto.includes(tipo);
        const subsedeCompativel = !subsede || subsedePonto === subsede ||
          subsedePonto.includes(subsede) || subsede.includes(subsedePonto);

        return nomeCompativel && ufCompativel && tipoCompativel && subsedeCompativel;
      });

      if (candidatos.length) return candidatos[0];

      const alternativas = EAD_MAPA_PONTOS.filter(p =>
        normalize(p[1]) === nomePonto &&
        (!ufPonto || normalize(p[2]) === ufPonto)
      );

      return alternativas.length === 1 ? alternativas[0] : null;
    }

    // ==================================================
    // EaD — LISTA DE MUNICÍPIOS PRÓXIMOS
    // ==================================================

    function eadHtmlMunicipiosProximos(selecionado) {
      const proximos = eadMapaObterMunicipiosProximos(selecionado);
      const porRodoviaProx = !!eadProximosRodovia.get(eadChaveMunicipio(selecionado));
      if (!eadProximosRodovia.has(eadChaveMunicipio(selecionado))) eadPedirProximosRodovia(selecionado, eadMapaObterMunicipiosProximosReta(selecionado));

      const conteudo = proximos.length
        ? proximos.map(item => {
            const r = item.registro;
            const distancia = item.distanciaProximidadeKm.toLocaleString("pt-BR", {
              minimumFractionDigits: 1,
              maximumFractionDigits: 2
            });

            const quantidadeCursos = eadCursosValidados(r).length;
            const unidadesPresenciais = presencialRegistrosAprovados().filter(row =>
              normalize(row.municipio) === normalize(r.municipio) &&
              normalize(row.uf) === normalize(r.uf)
            );
            const unidadesPorChave = new Map();
            unidadesPresenciais.forEach(row => {
              const chave = presencialIdentificadorAgrupamento(row);
              if (!unidadesPorChave.has(chave)) unidadesPorChave.set(chave, row);
            });
            const identificacaoUnidades = [...unidadesPorChave.values()].map(row => `
              <small class="ead-proximo-unidade">
                <strong>${escaparHTML(presencialRotuloUnidade(row))}</strong>
                · Subsede: ${escaparHTML(valorTexto(row.subsede))}
                · CNPJ da matriz: ${escaparHTML(presencialFormatarCnpjPortal(presencialCnpjMatriz(row)))}
                · CNPJ da unidade: ${escaparHTML(presencialFormatarCnpjPortal(presencialCnpjUnidade(row)))}
              </small>
            `).join("");

            return `
              <article class="ead-proximo-item">
                <div>
                  <strong>${escaparHTML(valorTexto(r.municipio))} - ${escaparHTML(valorTexto(r.uf))}</strong>
                  <small>
                    ${distancia} km ${item.porRodovia ? `por rodovia${item.tempoMin != null ? ` (${eadFormatarTempo(item.tempoMin)})` : ""}` : "em linha reta"} ·
                    ${quantidadeCursos} ${quantidadeCursos === 1 ? "curso validado" : "cursos validados"}
                  </small>
                  ${identificacaoUnidades}
                </div>
                <button
                  type="button"
                  data-ead-proximo="${escaparHTML(eadChaveMunicipio(r))}"
                >
                  Consultar
                </button>
              </article>
            `;
          }).join("")
        : `
          <p style="margin:10px 0 0;color:#60758b;font-size:13px;line-height:1.6">
            Nenhum outro município com cursos validados foi encontrado em um raio de
            ${EAD_RAIO_PROXIMIDADE_KM} km com as coordenadas disponíveis na base.
          </p>
        `;

      return `
        <section style="margin-top:22px">
          <div style="
            display:flex;
            align-items:center;
            justify-content:space-between;
            gap:10px;
            flex-wrap:wrap;
            border-bottom:1px solid #dce7f2;
            padding-bottom:9px
          ">
            <h4 style="margin:0;color:#174a7e;font-size:15px">
              Municípios próximos com cursos validados
            </h4>
            <span style="
              background:#e9faf6;
              color:#087963;
              padding:5px 9px;
              border-radius:20px;
              font-size:12px;
              font-weight:700
            ">
              ${proximos.length} encontrados
            </span>
          </div>

          <p style="margin:10px 0 0;color:#60758b;font-size:12px;line-height:1.6">
            ${porRodoviaProx || (EAD_RODOVIA_ATIVA && !eadMapaObterMunicipiosProximosReta(selecionado).length)
              ? `Distâncias por rodovia (de carro), considerando o limite de ${EAD_RAIO_PROXIMIDADE_KM} km.`
              : eadProximosPedindo.has(eadChaveMunicipio(selecionado))
                ? "Calculando as distâncias por rodovia… (por enquanto, em linha reta)"
                : `Distâncias em linha reta pelas coordenadas dos municípios, considerando o limite de ${EAD_RAIO_PROXIMIDADE_KM} km.`}
          </p>

          ${conteudo}
        </section>
      `;
    }

    function eadMapaVincularBotoesProximos() {
      const container = $("ead-mapa-detalhes");
      if (!container) return;

      container.querySelectorAll("[data-ead-proximo]").forEach(botao => {
        botao.addEventListener("click", () => {
          const chave = botao.dataset.eadProximo;

          const registro = eadRegistros.find(r =>
            eadChaveMunicipio(r) === chave
          );

          if (!registro) return;

          const filtroMunicipio = $("ead-filtro-municipio");
          if (filtroMunicipio) filtroMunicipio.value = registro.municipio || "";

          // Limpa os outros filtros para permitir consultar o município clicado.
          ["ead-filtro-uf", "ead-filtro-distancia", "ead-filtro-potencial"].forEach(id => {
            if ($(id)) $(id).value = "";
          });

          eadPaginaAtual = 1;
          renderizarAnaliseEaD();

          $("ead-mapa-painel")?.scrollIntoView({
            behavior: "smooth",
            block: "start"
          });
        });
      });
    }

    // ==================================================
    // EaD — DETALHES DO MUNICÍPIO SELECIONADO
    // ==================================================


    // ==================================================
    // PRESENCIAL — INDICADORES E CONSULTA POR SUBSEDE
    // ==================================================

    const PRESENCIAL_CAMPOS_STATUS = [
      "status_normalizado", "status_mapa", "status_original", "status",
      "situacao", "situacao_curso", "situacao_aprovacao",
      "status_aprovacao", "resultado_aprovacao"
    ];

    function presencialValorStatusAprovado(valor) {
      const status = normalize(valor);
      if (!status) return false;
      if (/(^|\s)(nao aprovado|reprovado|indeferido|cancelado|suspenso)(\s|$)/.test(status)) {
        return false;
      }
      return /(^|\s)(aprovado|validado|deferido)(\s|$)/.test(status);
    }

    function presencialStatusAprovado(row) {
      return PRESENCIAL_CAMPOS_STATUS.some(campo =>
        presencialValorStatusAprovado(row?.[campo])
      );
    }

    function presencialStatusExibicao(row) {
      const campoAprovado = PRESENCIAL_CAMPOS_STATUS.find(campo =>
        presencialValorStatusAprovado(row?.[campo])
      );
      const campoPreenchido = PRESENCIAL_CAMPOS_STATUS.find(campo =>
        row?.[campo] !== null && row?.[campo] !== undefined && String(row[campo]).trim()
      );
      const valor = campoAprovado ? row[campoAprovado] : campoPreenchido ? row[campoPreenchido] : "Sem status";
      return String(valor).replace(/_/g, " ");
    }

    function presencialIdentificadorUnidadeCuritiba(row) {
      const municipio = normalize(row?.municipio || "");
      if (municipio !== "curitiba") return "";

      const nomesUnidade = [
        row?.nome_unidade, row?.unidade, row?.nome
      ].map(normalize).filter(Boolean).join(" ");

      // Só separa Centro/Sede quando a própria linha presencial identifica a unidade.
      if (nomesUnidade.includes("centro")) return "curitiba-centro";
      if (nomesUnidade.includes("sede")) return "curitiba-sede";
      return "";
    }

    function presencialChaveUnidade(row) {
      const identificadorCuritiba = presencialIdentificadorUnidadeCuritiba(row);
      const identificador = String(row?.unidade_id || row?.cnpj || "").trim();
      const base = identificador || [
        row?.subsede,
        row?.municipio,
        row?.uf,
        row?.nome_unidade || row?.unidade || row?.nome,
        row?.endereco_normalizado || row?.endereco
      ].map(valor => normalize(valor)).filter(Boolean).join("|") || String(row?.id || "").trim();

      return `${String(base).toLowerCase()}${identificadorCuritiba ? `|${identificadorCuritiba}` : ""}`;
    }

    // Cada endereço físico permanece como uma unidade independente.
    // O CNPJ identifica o estabelecimento e o endereço diferencia as unidades,
    // evitando juntar a unidade antiga com a atual.
    function presencialEnderecoCanonico(row) {
      return normalize(row?.endereco_normalizado || row?.endereco || "");
    }

    function presencialNomeUnidadeCanonico(row) {
      return String(row?.nome_unidade || row?.unidade || row?.nome || row?.municipio || "").trim();
    }

    function presencialIdentificadorAgrupamento(row) {
      const cnpj = String(row?.cnpj || "").replace(/\D/g, "");
      const endereco = presencialEnderecoCanonico(row);
      if (cnpj.length === 14 && endereco) return `cnpj:${cnpj}|endereco:${endereco}`;

      const unidadeId = String(row?.unidade_id || "").trim();
      if (unidadeId) return `unidade:${normalize(unidadeId)}|endereco:${endereco}`;

      const nome = normalize(row?.nome_unidade || row?.unidade || row?.nome || "");
      return `endereco:${endereco || nome || presencialChaveUnidade(row)}`;
    }

    function presencialChaveCursoUnico(row) {
      return [
        presencialIdentificadorAgrupamento(row),
        normalize(row?.curso || ""),
        normalize(row?.cbo || row?.codigo_cbo || ""),
        normalize(row?.protocolo || row?.numero_protocolo || "")
      ].join("|");
    }

    function presencialRegistrosAprovados(registros = presencialGeoRegistros) {
      const unicos = new Map();
      (registros || []).forEach(row => {
        if (!presencialStatusAprovado(row)) return;
        const chave = String(row.id || [
          row.unidade_id, row.curso, row.cbo, row.protocolo
        ].map(v => String(v ?? "").trim()).join("|"));
        if (!unicos.has(chave)) unicos.set(chave, row);
      });
      return [...unicos.values()];
    }

    function presencialFormatarCnpjPortal(valor) {
      const digitos = String(valor ?? "").replace(/\D/g, "");
      if (digitos.length !== 14) return valorTexto(valor, "Não informado");
      return digitos.replace(
        /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,
        "$1.$2.$3/$4-$5"
      );
    }

    // Aceita os nomes de coluna mais comuns usados nas planilhas de matriz/filial.
    // O CNPJ da unidade continua sendo o CNPJ próprio do estabelecimento.
    function presencialCnpjMatriz(row) {
      const informado = row?.cnpj_matriz || row?.cnpj_da_matriz || row?.cnpj_sede ||
        row?.cnpj_raiz_estabelecimento || row?.cnpj_principal || "";
      if (informado) return informado;

      // Quando matriz e filial estão em linhas separadas, localiza a matriz
      // pelo mesmo radical do CNPJ e pelo estabelecimento 0001.
      const cnpjAtual = String(row?.cnpj_unidade || row?.cnpj_filial ||
        row?.cnpj_da_unidade || row?.cnpj_estabelecimento || row?.cnpj || "").replace(/\D/g, "");
      if (cnpjAtual.length !== 14) return "";
      const radical = cnpjAtual.slice(0, 8);
      const matriz = (presencialGeoRegistros || []).find(candidato => {
        const cnpj = String(candidato?.cnpj_unidade || candidato?.cnpj_filial ||
          candidato?.cnpj_da_unidade || candidato?.cnpj_estabelecimento || candidato?.cnpj || "").replace(/\D/g, "");
        return cnpj.length === 14 && cnpj.slice(0, 8) === radical && cnpj.slice(8, 12) === "0001";
      });
      return matriz?.cnpj_unidade || matriz?.cnpj_filial || matriz?.cnpj_da_unidade ||
        matriz?.cnpj_estabelecimento || matriz?.cnpj || "";
    }

    function presencialCnpjUnidade(row) {
      return row?.cnpj_unidade || row?.cnpj_filial || row?.cnpj_da_unidade ||
        row?.cnpj_estabelecimento || row?.cnpj || "";
    }

    // Em qual CNPJ o curso foi aprovado:
    //  - "sede": no CNPJ da unidade sede da subsede (ex.: curso do polo Araquari aprovado
    //    no CNPJ de Joinville) ou no CNPJ da matriz (ordem 0001);
    //  - "proprio": no CNPJ da própria unidade/polo.
    // CNPJs da sede de cada subsede = CNPJs usados pela unidade que tem o nome da subsede.
    let presencialCacheSede = { ref: null, tamanho: -1, mapa: new Map() };
    function presencialCnpjsSede(subsede) {
      const base = presencialGeoRegistros || [];
      if (presencialCacheSede.ref !== base || presencialCacheSede.tamanho !== base.length) {
        const mapa = new Map();
        presencialRegistrosAprovados().forEach(row => {
          const sub = normalize(row.subsede), nome = normalize(presencialNomeUnidadeCanonico(row) || row.municipio);
          const cnpj = String(presencialCnpjUnidade(row) || "").replace(/\D/g, "");
          if (!sub || cnpj.length !== 14) return;
          // A unidade sede é a que tem o mesmo nome da subsede (ex.: Joinville na subsede Joinville).
          if (nome === sub || normalize(row.municipio) === sub && nome === normalize(row.municipio)) {
            if (!mapa.has(sub)) mapa.set(sub, new Set());
            mapa.get(sub).add(cnpj);
          }
        });
        presencialCacheSede = { ref: base, tamanho: base.length, mapa };
      }
      return presencialCacheSede.mapa.get(normalize(subsede)) || new Set();
    }
    function presencialOrigemCnpj(row) {
      const cnpj = String(presencialCnpjUnidade(row) || "").replace(/\D/g, "");
      if (cnpj.length !== 14) return "";
      const sub = normalize(row.subsede), nome = normalize(presencialNomeUnidadeCanonico(row) || row.municipio);
      const ehASede = nome === sub;
      if (ehASede) return "proprio"; // a própria sede aprovou no CNPJ dela
      if (cnpj.slice(8, 12) === "0001" || presencialCnpjsSede(row.subsede).has(cnpj)) return "sede";
      return "proprio";
    }
    const PRESENCIAL_ORIGEM_ROTULO = { sede: "CNPJ da sede da subsede", proprio: "CNPJ próprio da unidade" };
    function presencialResumoOrigem(registros) {
      const sede = registros.filter(r => presencialOrigemCnpj(r) === "sede").length;
      const proprio = registros.filter(r => presencialOrigemCnpj(r) === "proprio").length;
      if (!sede) return ""; // tudo no CNPJ da própria unidade: não precisa avisar
      return `<small class="ead-presencial-origem-resumo">Aprovados no <strong>CNPJ próprio</strong>: ${proprio.toLocaleString("pt-BR")} · no <strong>CNPJ da sede</strong>: ${sede.toLocaleString("pt-BR")}</small>`;
    }

    function presencialTipoEstabelecimento(row) {
      const tipoInformado = normalize(
        row?.tipo_estabelecimento || row?.tipo_unidade || row?.tipo_cadastro ||
        row?.natureza_unidade || row?.matriz_filial || row?.tipo
      );
      if (/(matriz|sede)/.test(tipoInformado)) return "Matriz";
      if (/(filial|unidade)/.test(tipoInformado)) return "Unidade";

      // Primeiro identifica pelo CNPJ próprio do estabelecimento (ordem 0001 = matriz).
      const unidade = String(presencialCnpjUnidade(row) || "").replace(/\D/g, "");
      if (unidade.length === 14 && unidade.slice(8, 12) === "0001") return "Matriz";

      // Se houver CNPJ da matriz diferente do CNPJ próprio, este cartão é uma filial.
      const matriz = String(presencialCnpjMatriz(row) || "").replace(/\D/g, "");
      if (matriz.length === 14 && unidade.length === 14) {
        return matriz === unidade ? "Matriz" : "Unidade";
      }

      // Também procura a matriz entre os registros carregados, pelo mesmo radical do CNPJ.
      if (unidade.length === 14) {
        const radical = unidade.slice(0, 8);
        const existeMatriz = (presencialGeoRegistros || []).some(candidato => {
          const cnpj = String(presencialCnpjUnidade(candidato) || "").replace(/\D/g, "");
          return cnpj.length === 14 && cnpj.slice(0, 8) === radical && cnpj.slice(8, 12) === "0001";
        });
        if (existeMatriz) return "Unidade";
      }
      return "";
    }

    function presencialRotuloUnidade(row) {
      const nome = presencialNomeUnidadeCanonico(row) || valorTexto(row?.municipio);
      const tipo = presencialTipoEstabelecimento(row);
      return tipo ? `${nome} — ${tipo}` : nome;
    }

    // Nos cartões da lista, só acrescenta MATRIZ/UNIDADE quando a base
    // realmente contém os dois estabelecimentos do mesmo CNPJ-raiz.
    // O título usa o município (não o nome interno da unidade).
    function presencialRotuloCartao(row) {
      const municipio = valorTexto(row?.municipio);
      const cnpjUnidade = String(presencialCnpjUnidade(row) || "").replace(/\D/g, "");
      const cnpjMatriz = String(presencialCnpjMatriz(row) || "").replace(/\D/g, "");
      let temMatrizEFilial = false;

      if (cnpjUnidade.length === 14) {
        const raiz = cnpjUnidade.slice(0, 8);
        let temMatriz = false;
        let temFilial = false;

        (presencialGeoRegistros || []).forEach(candidato => {
          const cnpj = String(presencialCnpjUnidade(candidato) || "").replace(/\D/g, "");
          if (cnpj.length !== 14 || cnpj.slice(0, 8) !== raiz) return;
          if (cnpj.slice(8, 12) === "0001") temMatriz = true;
          else temFilial = true;
        });

        temMatrizEFilial = temMatriz && temFilial;
      }

      // Também reconhece bases que informam explicitamente o CNPJ da matriz.
      if (cnpjMatriz.length === 14 && cnpjUnidade.length === 14 &&
          cnpjMatriz.slice(0, 8) === cnpjUnidade.slice(0, 8) &&
          cnpjMatriz !== cnpjUnidade) {
        temMatrizEFilial = true;
      }

      if (temMatrizEFilial) {
        const tipo = presencialTipoEstabelecimento(row);
        if (tipo) return `${municipio} — ${tipo}`;
      }

      return presencialRotuloUnidade(row);
    }

    // Disponibilidade é independente para cada unidade física + curso aprovado.
    function presencialChaveTurma(row) {
      const unidadeKey = presencialChaveUnidade(row);
      const cursoKey = normalize(row?.curso || "").replace(/[^a-z0-9]/g, "");
      return unidadeKey && cursoKey ? `${unidadeKey}::${cursoKey}` : "";
    }

    async function presencialCarregarStatusTurmas() {
      presencialTurmasCache = new Map();
      if (!sb || !currentUser) return;
      try {
        // Lê de 1.000 em 1.000 (limite do Supabase por busca).
        const data = [];
        for (let inicio = 0; inicio < 100000; inicio += 1000) {
          const { data: pagina, error } = await sb.from(PRESENCIAL_TURMAS_TABLE)
            .select("unidade_key, curso_chave, status_turma, atualizado_em, atualizado_por")
            .order("unidade_key").order("curso_chave")
            .range(inicio, inicio + 999);
          if (error) throw error;
          data.push(...(pagina || []));
          if (!pagina || pagina.length < 1000) break;
        }
        data.forEach(item => {
          presencialTurmasCache.set(`${item.unidade_key}::${item.curso_chave}`, item);
        });
      } catch (error) {
        console.warn("Status de turmas presenciais ainda não configurado:", error);
      }
    }

    function presencialStatusTurma(row) {
      const key = presencialChaveTurma(row);
      const cursoKey = normalize(row?.curso || "").replace(/[^a-z0-9]/g, "");
      return presencialTurmasCache.get(key) || { unidade_key: presencialChaveUnidade(row), curso_chave: cursoKey, status_turma: "sem_turma" };
    }

    async function presencialSalvarStatusTurma(row, status, controle) {
      if (currentProfile?.role !== "admin") {
        alert("Somente administradores podem alterar a disponibilidade das turmas.");
        return;
      }
      const unidadeKey = presencialChaveUnidade(row);
      const cursoKey = normalize(row?.curso || "").replace(/[^a-z0-9]/g, "");
      if (!unidadeKey || !cursoKey) {
        alert("Não foi possível identificar a unidade física e o curso para salvar a disponibilidade.");
        return;
      }
      if (!["turma_aberta", "sem_turma"].includes(status)) return;
      if (controle) controle.disabled = true;
      try {
        const payload = {
          unidade_key: unidadeKey,
          unidade_id: String(row?.unidade_id || ""),
          nome_unidade: String(row?.nome_unidade || row?.unidade || row?.municipio || ""),
          municipio: String(row?.municipio || ""),
          uf: String(row?.uf || ""),
          subsede: String(row?.subsede || ""),
          curso: String(row?.curso || ""),
          curso_chave: cursoKey,
          status_turma: status,
          atualizado_por: currentUser.id,
          atualizado_em: new Date().toISOString()
        };
        const { data, error } = await sb.from(PRESENCIAL_TURMAS_TABLE)
          .upsert(payload, { onConflict: "unidade_key,curso_chave" })
          .select("unidade_key, curso_chave, status_turma, atualizado_em, atualizado_por")
          .single();
        if (error) throw error;
        presencialTurmasCache.set(`${unidadeKey}::${cursoKey}`, data || payload);
        if (controle) {
          controle.dataset.saved = "true";
          controle.title = `Atualizado em ${presencialFormatarDataPortal(payload.atualizado_em)}`;
        }
        const bloco = controle?.closest(".ead-presencial-disponibilidade");
        const aviso = bloco?.querySelector("small");
        const rotulo = bloco?.querySelector(".ead-presencial-status-turma");
        if (rotulo) {
          rotulo.textContent = status === "turma_aberta" ? "Tem turma aberta" : "Não tem turma aberta";
          rotulo.classList.toggle("is-aberta", status === "turma_aberta");
          rotulo.classList.toggle("is-sem-turma", status !== "turma_aberta");
        }
        if (aviso) aviso.textContent = status === "turma_aberta"
          ? "Turma aberta nesta unidade física."
          : "Sem turma aberta nesta unidade. Necessário captar 15 jovens.";
      } catch (error) {
        console.error("Erro ao salvar disponibilidade da turma:", error);
        alert(`Não foi possível salvar a disponibilidade. Confira a tabela e as políticas RLS no Supabase. ${friendlyError(error)}`);
        if (controle) controle.value = presencialStatusTurma(row).status_turma;
      } finally {
        if (controle) controle.disabled = false;
      }
    }

    // Localiza a URL pública/assinada do PDF do protocolo. A tabela pode usar
    // qualquer um dos nomes conhecidos abaixo; campos sem URL HTTP(S) são ignorados.
    function presencialLinkProtocolo(row) {
      const campos = [
        "link_protocolo", "url_protocolo", "protocolo_url", "arquivo_protocolo_url",
        "documento_protocolo_url", "link_documento_protocolo", "url_documento_protocolo",
        "link_pdf", "url_pdf", "pdf_protocolo", "arquivo_url", "documento_url",
        "anexo_url", "protocolo_arquivo", "arquivo_protocolo", "documento_protocolo"
      ];
      for (const campo of campos) {
        const bruto = row?.[campo];
        const valor = typeof bruto === "string"
          ? bruto.trim()
          : (bruto && typeof bruto === "object"
            ? String(bruto.url || bruto.href || bruto.publicUrl || bruto.signedUrl || bruto.download_url || "").trim()
            : "");
        if (!valor) continue;
        try {
          const url = new URL(valor, window.location.href);
          if (url.protocol === "https:" || url.protocol === "http:") return url.href;
        } catch (_) { /* ignora campos que não contenham uma URL válida */ }
      }
      return "";
    }

    async function presencialCarregarProtocolos() {
      presencialProtocolosCache = new Map();
      presencialProtocolosTabelaDisponivel = false;
      if (!sb || !currentUser) return;
      try {
        // O Supabase devolve no máximo 1.000 linhas por busca: lê de 1.000 em 1.000.
        // (Sem isso, cada PDF novo "empurrava" um antigo para fora da lista e o
        // total de pendentes não diminuía.)
        const data = [];
        for (let inicio = 0; inicio < 100000; inicio += 1000) {
          const { data: pagina, error } = await sb
            .from(PRESENCIAL_PROTOCOLOS_TABLE)
            .select("id, registro_id, origem, unidade_id, municipio, uf, subsede, curso, protocolo, nome_arquivo, storage_path, created_at")
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(inicio, inicio + 999);
          if (error) throw error;
          data.push(...(pagina || []));
          if (!pagina || pagina.length < 1000) break;
        }
        presencialProtocolosTabelaDisponivel = true;
        // Os protocolos também ficam disponíveis para todas as subsedes
        // aos usuários que receberam acesso à Análise Geográfica EaD.
        (data || []).forEach(doc => {
          if (doc.registro_id && !presencialProtocolosCache.has(String(doc.registro_id))) {
            presencialProtocolosCache.set(String(doc.registro_id), doc);
          }
          if (doc.id && !presencialProtocolosCache.has(`doc:${String(doc.id)}`)) {
            presencialProtocolosCache.set(`doc:${String(doc.id)}`, doc);
          }
        });
      } catch (error) {
        console.warn("Documentos de protocolos presenciais ainda não configurados:", error);
      }
    }

    function presencialModalProtocoloGarantir() {
      let modal = $("presencial-protocolo-modal");
      if (modal) return modal;
      modal = document.createElement("div");
      modal.id = "presencial-protocolo-modal";
      modal.className = "presencial-protocolo-modal";
      modal.hidden = true;
      modal.innerHTML = `
        <div class="presencial-protocolo-modal-fundo" data-protocolo-fechar></div>
        <section class="presencial-protocolo-modal-card" role="dialog" aria-modal="true" aria-labelledby="presencial-protocolo-titulo">
          <div class="presencial-protocolo-modal-topo">
            <div><span class="section-kicker">GESTÃO DE DOCUMENTOS</span><h3 id="presencial-protocolo-titulo">Adicionar protocolo</h3></div>
            <button type="button" class="presencial-protocolo-fechar" aria-label="Fechar" data-protocolo-fechar>×</button>
          </div>
          <div id="presencial-protocolo-contexto" class="presencial-protocolo-contexto"></div>
          <form id="presencial-protocolo-form">
            <label for="presencial-protocolo-arquivo">Arquivo PDF do protocolo</label>
            <input id="presencial-protocolo-arquivo" name="arquivo" type="file" accept="application/pdf,.pdf" required>
            <small>Somente PDF · tamanho máximo de 20 MB.</small>
            <p id="presencial-protocolo-mensagem" role="status" aria-live="polite"></p>
            <div class="presencial-protocolo-acoes">
              <button type="button" class="presencial-protocolo-cancelar" data-protocolo-fechar>Cancelar</button>
              <button type="submit" class="presencial-protocolo-salvar">Enviar protocolo</button>
            </div>
          </form>
        </section>`;
      document.body.appendChild(modal);
      modal.querySelectorAll("[data-protocolo-fechar]").forEach(btn => btn.addEventListener("click", () => {
        modal.hidden = true;
        $("presencial-protocolo-form")?.reset();
      }));
      $("presencial-protocolo-form")?.addEventListener("submit", presencialSalvarProtocolo);
      return modal;
    }

    let presencialRegistroEmEdicao = null;

    function presencialAbrirModalProtocolo(row) {
      if (currentProfile?.role !== "admin") {
        alert("Somente administradores podem adicionar ou substituir protocolos.");
        return;
      }
      if (!protocoloRegistroKey(row)) {
        alert("Este registro não possui um identificador único. Não é possível vincular o PDF com segurança.");
        return;
      }
      presencialRegistroEmEdicao = row;
      const modal = presencialModalProtocoloGarantir();
      const existente = presencialDocumentoDoRegistro(row);
      $("presencial-protocolo-titulo").textContent = existente ? "Substituir protocolo" : "Adicionar protocolo";
      $("presencial-protocolo-contexto").textContent = [
        row.nome_unidade || row.municipio,
        `${row.municipio || ""} - ${row.uf || ""}`,
        row.subsede ? `Subsede ${row.subsede}` : "",
        row.curso || "Curso não informado",
        row.protocolo ? `Protocolo ${row.protocolo}` : ""
      ].filter(Boolean).join(" · ");
      $("presencial-protocolo-mensagem").textContent = existente
        ? `Documento atual: ${existente.nome_arquivo || "PDF cadastrado"}. Selecione outro PDF para substituí-lo.`
        : "O PDF ficará vinculado somente a este curso e a esta unidade.";
      $("presencial-protocolo-arquivo").value = "";
      modal.hidden = false;
    }

    async function presencialSalvarProtocolo(event) {
      event.preventDefault();
      const mensagem = $("presencial-protocolo-mensagem");
      const form = $("presencial-protocolo-form");
      const botao = form?.querySelector('button[type="submit"]');
      const arquivo = $("presencial-protocolo-arquivo")?.files?.[0];
      const row = presencialRegistroEmEdicao;
      if (currentProfile?.role !== "admin") return;
      if (!protocoloRegistroKey(row)) return;
      if (!arquivo) { if (mensagem) mensagem.textContent = "Selecione um arquivo PDF."; return; }
      if (!(arquivo.type === "application/pdf" || /\.pdf$/i.test(arquivo.name))) {
        if (mensagem) mensagem.textContent = "Formato inválido. Envie somente arquivos PDF.";
        return;
      }
      if (arquivo.size > 20 * 1024 * 1024) {
        if (mensagem) mensagem.textContent = "O arquivo ultrapassa o limite de 20 MB.";
        return;
      }
      if (!sb?.storage) { if (mensagem) mensagem.textContent = "O Storage do Supabase não está disponível."; return; }

      setLoading(botao, true, "Enviando PDF...");
      if (mensagem) mensagem.textContent = "Enviando documento com segurança...";
      let novoCaminho = "";
      try {
        const documentoCorrespondente = presencialDocumentoDoRegistro(row);
        // Só reaproveita o registro de um documento EaD quando o próprio curso é do EaD.
        // (Antes, um PDF enviado para um curso PRESENCIAL podia ir parar no registro de um
        // curso EaD da mesma cidade e apagar o arquivo dele.)
        const documentoEaD = protocoloOrigem(row) === "ead" && documentoCorrespondente &&
          normalize(documentoCorrespondente.origem) === "ead"
          ? documentoCorrespondente
          : null;
        const registroKey = String(documentoEaD?.registro_id || protocoloRegistroKey(row));
        const origem = documentoEaD ? "ead" : protocoloOrigem(row);
        // O arquivo antigo só é apagado se for DESTE MESMO curso (mesmo registro).
        const antigo = presencialProtocolosCache.get(registroKey) ||
          (documentoCorrespondente && String(documentoCorrespondente.registro_id) === registroKey ? documentoCorrespondente : null);
        const nomeSeguro = arquivo.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-100) || "protocolo.pdf";
        novoCaminho = `${origem}/protocolos/${encodeURIComponent(registroKey).replace(/%/g, "_")}/${Date.now()}-${nomeSeguro}`;
        const { error: uploadError } = await sb.storage.from(PRESENCIAL_PROTOCOLOS_BUCKET)
          .upload(novoCaminho, arquivo, { contentType: "application/pdf", upsert: false });
        if (uploadError) throw uploadError;

        const payload = {
          registro_id: registroKey,
          origem,
          unidade_id: String(documentoEaD?.unidade_id || row.unidade_id || ""),
          municipio: String(documentoEaD?.municipio || row.municipio || ""),
          uf: String(documentoEaD?.uf || row.uf || ""),
          subsede: String(documentoEaD?.subsede || row.subsede || row.subsede_responsavel || ""),
          curso: String(documentoEaD?.curso || row.curso || ""),
          protocolo: String(documentoEaD?.protocolo || row.protocolo || row.numero_protocolo || ""),
          nome_arquivo: arquivo.name,
          storage_path: novoCaminho
        };
        const { error: saveError } = await sb.from(PRESENCIAL_PROTOCOLOS_TABLE)
          .upsert(payload, { onConflict: "registro_id" });
        if (saveError) throw saveError;

        presencialProtocolosCache.set(registroKey, { ...payload, created_at: new Date().toISOString() });
        if (antigo?.storage_path && antigo.storage_path !== novoCaminho) {
          const { error: removeError } = await sb.storage.from(PRESENCIAL_PROTOCOLOS_BUCKET).remove([antigo.storage_path]);
          if (removeError) console.warn("O protocolo anterior permaneceu no Storage:", removeError);
        }
        if (mensagem) mensagem.textContent = "Protocolo salvo! Atualizando a consulta...";
        $("presencial-protocolo-modal").hidden = true;
        try { protocolosRenderizarPendencias(); } catch (_) { /* painel ainda não existe */ }
        if (origem === "ead") {
          eadVincularGerenciadorProtocolos();
          if (presencialUltimaConsulta) {
            presencialRenderizarCursosDoMunicipio(
              presencialUltimaConsulta.municipio,
              presencialUltimaConsulta.uf,
              presencialUltimaConsulta.subsede,
              presencialUltimaConsulta.unidadeCuritiba || ""
            );
          }
        } else if (presencialUltimaConsulta) {
          presencialRenderizarCursosDoMunicipio(
            presencialUltimaConsulta.municipio,
            presencialUltimaConsulta.uf,
            presencialUltimaConsulta.subsede,
            presencialUltimaConsulta.unidadeCuritiba || "",
            presencialUltimaConsulta.unidadeId || "",
            "",
            presencialUltimaConsulta.nomeUnidade || ""
          );
        }
      } catch (error) {
        if (novoCaminho) {
          await sb.storage.from(PRESENCIAL_PROTOCOLOS_BUCKET).remove([novoCaminho]).catch(() => {});
        }
        console.error("Erro ao salvar protocolo presencial:", error);
        if (mensagem) mensagem.textContent = `Não foi possível salvar: ${friendlyError(error)}. Confira se executou o SQL de configuração.`;
      } finally {
        setLoading(botao, false);
      }
    }

    async function presencialBaixarProtocolo(row) {
      const chave = protocoloRegistroKey(row);
      const doc = presencialDocumentoDoRegistro(row);
      if (!doc?.storage_path) {
        alert("Ainda não há PDF cadastrado para este curso.");
        return;
      }
      try {
        const { data, error } = await sb.storage.from(PRESENCIAL_PROTOCOLOS_BUCKET)
          .createSignedUrl(doc.storage_path, 60);
        if (error) throw error;
        const link = document.createElement("a");
        link.href = data.signedUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.download = doc.nome_arquivo || "protocolo.pdf";
        document.body.appendChild(link);
        link.click();
        link.remove();
      } catch (error) {
        console.error("Erro ao gerar link do protocolo:", error);
        alert(`Não foi possível abrir o PDF: ${friendlyError(error)}`);
      }
    }

    function eadVincularGerenciadorProtocolos() {
      const container = $("ead-mapa-detalhes");
      if (!container) return;
      container.querySelectorAll("[data-ead-documento]").forEach(area => {
        const chave = area.dataset.eadDocumento;
        const partesChave = chave.split("|");
        const row = { _protocolo_key: chave, _document_origin: "ead", municipio: eadMunicipioContexto,
          uf: eadUfContexto, subsede_responsavel: eadSubsedeContexto,
          curso: partesChave[2] || "Curso EaD", protocolo: partesChave[3] || "" };
        const doc = presencialDocumentoDoRegistro(row);
        area.replaceChildren();
        if (doc?.storage_path) {
          const nome = document.createElement("span");
          nome.className = "ead-presencial-documento-nome";
          nome.textContent = doc.nome_arquivo || "PDF disponível";
          area.appendChild(nome);
          const baixar = document.createElement("button");
          baixar.type = "button";
          baixar.className = "ead-presencial-baixar-protocolo";
          baixar.textContent = "↓ Baixar PDF";
          baixar.addEventListener("click", () => presencialBaixarProtocolo(row));
          area.appendChild(baixar);
        } else {
          const aviso = document.createElement("span");
          aviso.className = "ead-presencial-link-indisponivel";
          aviso.textContent = "PDF ainda não cadastrado";
          area.appendChild(aviso);
        }
        if (currentProfile?.role === "admin") {
          const adicionar = document.createElement("button");
          adicionar.type = "button";
          adicionar.className = "ead-presencial-adicionar-protocolo";
          adicionar.textContent = doc ? "Substituir PDF" : "+ Adicionar PDF";
          adicionar.addEventListener("click", () => presencialAbrirModalProtocolo(row));
          area.appendChild(adicionar);
        }
      });
    }

    function presencialVincularGerenciadorProtocolos(registrosMunicipio) {
      const container = $("ead-mapa-detalhes");
      if (!container) return;
      const cards = container.querySelectorAll(".ead-presencial-curso");
      cards.forEach((card, index) => {
        const row = registrosMunicipio[index];
        if (!row) return;
        const area = card.querySelector(".ead-presencial-protocolo-link");
        if (!area) return;
        area.replaceChildren();
        area.classList.add("ead-presencial-protocolo-acoes");
        const doc = presencialDocumentoDoRegistro(row);
        if (doc?.storage_path) {
          const nome = document.createElement("span");
          nome.className = "ead-presencial-documento-nome";
          nome.textContent = doc.nome_arquivo || "Protocolo PDF disponível";
          area.appendChild(nome);
          const baixar = document.createElement("button");
          baixar.type = "button";
          baixar.className = "ead-presencial-baixar-protocolo";
          baixar.textContent = "↓ Baixar protocolo";
          baixar.addEventListener("click", () => presencialBaixarProtocolo(row));
          area.appendChild(baixar);
        } else {
          const aviso = document.createElement("span");
          aviso.className = "ead-presencial-link-indisponivel";
          aviso.textContent = "PDF ainda não cadastrado";
          area.appendChild(aviso);
        }
        if (currentProfile?.role === "admin") {
          const adicionar = document.createElement("button");
          adicionar.type = "button";
          adicionar.className = "ead-presencial-adicionar-protocolo";
          adicionar.textContent = doc ? "Substituir PDF" : "+ Adicionar PDF";
          adicionar.addEventListener("click", () => presencialAbrirModalProtocolo(row));
          area.appendChild(adicionar);
        }
      });
    }

    function presencialSubsedeCompativel(valorRegistro, valorFiltro) {
      const registro = normalize(valorRegistro);
      const filtro = normalize(valorFiltro);
      if (!filtro) return true;
      return registro === filtro;
    }

    function presencialEnderecoExibicao(row) {
      // Mantém o endereço original de cada unidade, inclusive unidades antigas.
      return valorTexto(row?.endereco || row?.endereco_normalizado);
    }

    function presencialRotuloEndereco(row) {
      // Identifica os endereços antigos pelo município, logradouro e número exato.
      // A checagem por número isolado evita falhas com vírgulas, hífens, CEP e complementos.
      const endereco = normalize(presencialEnderecoExibicao(row)).replace(/\s+/g, " ").trim();
      const municipio = normalize(row?.municipio || "");
      const antigoJoinville = municipio === "joinville" &&
        endereco.includes("rua ararangua") && /(?:^|\D)242(?:\D|$)/.test(endereco);
      const antigoLondrina = municipio === "londrina" &&
        endereco.includes("rua edwy taques de araujo") && /(?:^|\D)900(?:\D|$)/.test(endereco);
      return antigoJoinville || antigoLondrina ? "Endereço antigo" : "Endereço da unidade";
    }

    function presencialHtmlEndereco(row) {
      const endereco = presencialEnderecoExibicao(row);
      if (!endereco || endereco === "Não informado") return "";
      return `<small class="ead-presencial-endereco-lista"><strong>${escaparHTML(presencialRotuloEndereco(row))}:</strong> ${escaparHTML(endereco)}</small>`;
    }

    function presencialFormatarDataPortal(valor) {
      if (!valor) return "Não informado";
      const texto = String(valor).trim();
      const dataIso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (dataIso) return `${dataIso[3]}/${dataIso[2]}/${dataIso[1]}`;
      return texto;
    }

    function presencialSubsedeDoMunicipio(registroEad, ponto = null) {
      // O módulo Presencial usa exclusivamente a subsede da própria base presencial.
      // Não herda subsede_responsavel nem o ponto de referência do cadastro EaD.
      const registroPresencial = presencialGeoRegistros.find(row =>
        normalize(row.municipio) === normalize(registroEad?.municipio) &&
        normalize(row.uf) === normalize(registroEad?.uf) &&
        String(row.subsede || "").trim()
      );
      return String(registroPresencial?.subsede || "").trim();
    }

    function presencialAgruparMunicipiosDaSubsede(subsede) {
      const aprovados = presencialRegistrosAprovados().filter(row =>
        presencialSubsedeCompativel(row.subsede, subsede)
      );
      const grupos = new Map();

      aprovados.forEach(row => {
        const municipio = String(row.municipio || "").trim();
        const uf = String(row.uf || "").trim();
        if (!municipio || !uf) return;

        const identificadorCuritiba = presencialIdentificadorUnidadeCuritiba(row);
        const nomeUnidade = String(row.nome_unidade || row.unidade || row.nome || "").trim();
        const identificadorUnidade = presencialIdentificadorAgrupamento(row);
        // Um cartão por unidade/polo (pelo nome da unidade: Joinville, Araquari, Itapoá...).
        // Os vários cadastros/endereços da mesma unidade ficam juntos.
        // Curitiba continua separada em Centro e Sede.
        const nomePolo = presencialNomeUnidadeCanonico(row) || municipio;
        const chave = `${normalize(municipio)}|${normalize(uf)}|${normalize(subsede)}|${identificadorCuritiba || ""}|${normalize(nomePolo)}`;

        if (!grupos.has(chave)) {
          const rotuloUnidade = identificadorCuritiba === "curitiba-centro"
            ? "Curitiba — Centro"
            : identificadorCuritiba === "curitiba-sede"
              ? "Curitiba — Sede"
              : nomePolo;

          grupos.set(chave, {
            municipio,
            uf,
            identificadorCuritiba,
            identificadorUnidade,
            rotuloUnidade,
            nomeUnidade,
            nomePolo,
            endereco: presencialEnderecoExibicao(row),
            registros: new Map(),
            unidades: new Set([identificadorUnidade]),
            cursos: new Set()
          });
        }

        const grupo = grupos.get(chave);
        grupo.unidades.add(identificadorUnidade);
        const chaveCurso = presencialChaveCursoUnico(row);
        if (!grupo.registros.has(chaveCurso)) {
          grupo.registros.set(chaveCurso, row);
          const curso = normalize(row.curso);
          if (curso) grupo.cursos.add(curso);
        }
      });

      return [...grupos.values()].map(grupo => {
        const registrosUnicos = [...grupo.registros.values()];
        // Um registro por endereço diferente (para mostrar os endereços no cartão).
        const porEndereco = new Map();
        registrosUnicos.forEach(r => {
          const e = normalize(presencialEnderecoExibicao(r));
          if (e && e !== "nao informado" && !porEndereco.has(e)) porEndereco.set(e, r);
        });
        return {
          ...grupo,
          // Com uma unidade só, o Consultar abre direto nela; com várias, abre todas do município.
          identificadorUnidade: grupo.unidades.size === 1 ? [...grupo.unidades][0] : "",
          registros: registrosUnicos,
          registrosEndereco: [...porEndereco.values()],
          totalCursosAprovados: registrosUnicos.length,
          totalCursosDiferentes: grupo.cursos.size,
          // Unidades = endereços diferentes (o mesmo endereço pode ter vários cadastros).
          totalUnidades: porEndereco.size || grupo.unidades.size
        };
      }).sort((a, b) =>
        String(a.rotuloUnidade || a.municipio).localeCompare(
          String(b.rotuloUnidade || b.municipio), "pt-BR"
        )
      );
    }

    function presencialRenderizarBuscaCurso(termo) {
      const container = $("ead-mapa-detalhes");
      if (!container) return;

      const busca = normalize(termo);
      presencialUltimaBusca = String(termo || "").trim();
      if (!busca) {
        eadMapaRenderizarDetalhes(null);
        return;
      }

      // Mantém a pesquisa ampla, mas quando o termo corresponde a um curso,
      // cada resultado passa a representar a unidade + curso encontrado.
      const aprovados = presencialRegistrosAprovados().filter(row => {
        const campos = [row.municipio, row.uf, row.nome_unidade, row.unidade, row.nome,
          row.endereco, row.endereco_normalizado, row.subsede, row.curso, row.cbo,
          row.codigo_cbo, row.protocolo, row.numero_protocolo];
        return campos.some(valor => normalize(valor || "").includes(busca));
      });
      const buscaPorCurso = aprovados.some(row => normalize(row.curso || "").includes(busca));
      const grupos = new Map();

      aprovados.forEach(row => {
        const municipio = String(row.municipio || "").trim();
        const uf = String(row.uf || "").trim();
        const subsede = String(row.subsede || "").trim();
        if (!municipio || !uf) return;

        const unidadeId = presencialIdentificadorAgrupamento(row);
        const cursoEncontrado = buscaPorCurso && normalize(row.curso || "").includes(busca)
          ? String(row.curso || "").trim()
          : "";
        // Se a busca for por curso, não mistura cursos diferentes no mesmo cartão.
        const unidadeKey = `${normalize(municipio)}|${normalize(uf)}|${normalize(subsede)}|${unidadeId}`;
        const chave = cursoEncontrado ? `${unidadeKey}|curso:${normalize(cursoEncontrado)}` : unidadeKey;

        if (!grupos.has(chave)) {
          grupos.set(chave, {
            municipio, uf, subsede, unidadeId,
            nome: presencialRotuloUnidade(row) || municipio,
            endereco: presencialEnderecoExibicao(row),
            cursoDireto: cursoEncontrado,
            cursos: new Map(),
            protocolos: new Set()
          });
        }
        const grupo = grupos.get(chave);
        const cursoKey = normalize(row.curso);
        if (cursoKey && !grupo.cursos.has(cursoKey)) grupo.cursos.set(cursoKey, row.curso);
        const protocolo = String(row.protocolo || row.numero_protocolo || "").trim();
        if (protocolo) grupo.protocolos.add(protocolo);
      });

      const resultados = [...grupos.values()].sort((a, b) =>
        `${a.nome} ${a.municipio} ${a.cursoDireto || ""}`.localeCompare(
          `${b.nome} ${b.municipio} ${b.cursoDireto || ""}`, "pt-BR"
        )
      );

      container.innerHTML = `
        <section class="ead-presencial-subsede ead-presencial-busca-resultados">
          <div class="ead-presencial-detalhe-topo">
            <div>
              <h4>Resultados da consulta presencial: ${escaparHTML(termo)}</h4>
              <p>${buscaPorCurso
                ? "Cursos encontrados nas unidades presenciais aprovadas. Consultar abre diretamente o curso pesquisado."
                : "Pesquisa por município, unidade, endereço, subsede, curso ou protocolo. Exibindo registros presenciais aprovados."}</p>
            </div>
            <span class="ead-presencial-contagem">${resultados.length} resultado(s)</span>
          </div>
          ${resultados.map(item => `
            <article class="ead-presencial-municipio">
              <div class="ead-presencial-municipio-info">
                <strong>${escaparHTML(item.nome)} — ${escaparHTML(item.municipio)} / ${escaparHTML(item.uf)}</strong>
                <small>${item.cursos.size} curso(s) aprovado(s) · ${item.protocolos.size} protocolo(s) · Subsede ${escaparHTML(item.subsede || "Não informada")}</small>
                <small class="ead-presencial-endereco-lista"><strong>${escaparHTML(presencialRotuloEndereco({ municipio: item.municipio, endereco: item.endereco }))}:</strong> ${escaparHTML(item.endereco)}</small>
                <small class="ead-presencial-cursos-encontrados">${[...item.cursos.values()].map(escaparHTML).join(" · ")}</small>
              </div>
              <button type="button" class="ead-presencial-consultar"
                data-presencial-municipio="${escaparHTML(item.municipio)}"
                data-presencial-uf="${escaparHTML(item.uf)}"
                data-presencial-subsede="${escaparHTML(item.subsede)}"
                data-presencial-unidade-id="${escaparHTML(item.unidadeId)}"
                data-presencial-curso="${escaparHTML(item.cursoDireto || "")}">Consultar</button>
            </article>
          `).join("") || '<p class="ead-presencial-vazio">Nenhuma unidade com curso presencial aprovado foi encontrada para essa pesquisa. Verifique se o município possui registros na base presencial.</p>'}
        </section>
      `;

      presencialVincularBotoesConsulta();
    }

    function presencialRenderizarBlocoSubsede(registroEad, ponto = null) {
      const subsede = presencialSubsedeDoMunicipio(registroEad, ponto);
      if (!subsede) return "";

      const municipios = presencialAgruparMunicipiosDaSubsede(subsede);
      const totalCursos = municipios.reduce((total, item) => total + item.totalCursosAprovados, 0);
      const totalUnidades = new Set(
        municipios.flatMap(item => [...item.unidades])
      ).size;

      const itens = municipios.map(item => `
        <article class="ead-presencial-municipio">
          <div class="ead-presencial-municipio-info">
            <strong>${escaparHTML(String(item.rotuloUnidade || item.municipio).replace(new RegExp("\\s*-\\s*" + item.uf + "$", "i"), ""))} - ${escaparHTML(item.uf)}</strong>
            <small>
              ${item.totalCursosAprovados.toLocaleString("pt-BR")} cursos aprovados
              · ${item.totalUnidades.toLocaleString("pt-BR")} ${item.totalUnidades === 1 ? "unidade" : "unidades"}
            </small>
            ${presencialResumoOrigem(item.registros || [])}
            ${(item.registrosEndereco || []).slice(0, 4).map(presencialHtmlEndereco).join("")}
            ${(item.registrosEndereco || []).length > 4 ? `<small class="ead-presencial-endereco-lista">+ ${item.registrosEndereco.length - 4} endereço(s) — clique em Consultar</small>` : ""}
          </div>
          <button
            type="button"
            class="ead-presencial-consultar"
            data-presencial-municipio="${escaparHTML(item.municipio)}"
            data-presencial-uf="${escaparHTML(item.uf)}"
            data-presencial-subsede="${escaparHTML(subsede)}"
            data-presencial-unidade-curitiba="${escaparHTML(item.identificadorCuritiba || "")}"
            data-presencial-unidade-id="${escaparHTML(item.identificadorUnidade || "")}"
            data-presencial-nome-unidade="${escaparHTML(item.identificadorCuritiba ? "" : (item.nomePolo || ""))}"
          >Consultar</button>
        </article>
      `).join("");

      return `
        <section class="ead-presencial-subsede">
          <div class="ead-presencial-subsede-topo">
            <div>
              <h4>Municípios vinculados à Subsede ${escaparHTML(subsede)}</h4>
              <p>Consulte os cursos presenciais aprovados nos municípios atendidos por esta subsede.</p>
            </div>
            <span class="ead-presencial-contagem">${municipios.length} encontrados</span>
          </div>

          <div class="ead-presencial-resumo">
            <span><strong>${totalCursos.toLocaleString("pt-BR")}</strong> cursos aprovados</span>
            <span><strong>${totalUnidades.toLocaleString("pt-BR")}</strong> unidades</span>
          </div>

          <p class="ead-presencial-nota">
            O vínculo é definido pela Subsede cadastrada na base presencial, sem aplicar raio de distância.
          </p>

          ${itens || '<p class="ead-presencial-vazio">Nenhum curso aprovado foi encontrado para esta subsede.</p>'}
        </section>
      `;
    }

    function presencialRenderizarCursosDoMunicipio(municipio, uf, subsede, unidadeCuritiba = "", unidadeId = "", cursoSelecionado = "", nomeUnidade = "") {
      const container = $("ead-mapa-detalhes");
      if (!container) return;

      const registros = presencialRegistrosAprovados().filter(row =>
        normalize(row.municipio) === normalize(municipio) &&
        normalize(row.uf) === normalize(uf) &&
        presencialSubsedeCompativel(row.subsede, subsede) &&
        (!unidadeCuritiba || presencialIdentificadorUnidadeCuritiba(row) === unidadeCuritiba) &&
        (!unidadeId || presencialIdentificadorAgrupamento(row) === unidadeId) &&
        (!nomeUnidade || normalize(presencialNomeUnidadeCanonico(row) || row.municipio) === normalize(nomeUnidade)) &&
        (!cursoSelecionado || normalize(row.curso) === normalize(cursoSelecionado))
      );

      const registrosUnicos = new Map();
      registros.forEach(row => {
        const chaveCurso = presencialChaveCursoUnico(row);
        if (!registrosUnicos.has(chaveCurso)) registrosUnicos.set(chaveCurso, row);
      });
      const registrosExibicao = [...registrosUnicos.values()].sort((a, b) =>
        String(a.curso || "").localeCompare(String(b.curso || ""), "pt-BR")
      );

      presencialUltimaConsulta = { municipio, uf, subsede, unidadeCuritiba, unidadeId, nomeUnidade };
      const unidades = new Set(registrosExibicao.map(presencialIdentificadorAgrupamento).filter(Boolean));

      const cursosHtml = registrosExibicao.map((row, index) => {
        const status = presencialStatusExibicao(row);
        const portaria = row.portaria || row.numero_portaria || row.portaria_autorizacao || "";
        return `
          <article class="ead-presencial-curso" data-origem-cnpj="${presencialOrigemCnpj(row)}">
            <div class="ead-presencial-curso-topo">
              <strong>${index + 1}. ${escaparHTML(valorTexto(row.curso, "Curso não informado"))}</strong>
              <span>${escaparHTML(status)}</span>
              ${presencialOrigemCnpj(row) ? `<span class="ead-origem-selo ead-origem-${presencialOrigemCnpj(row)}">Aprovado no ${PRESENCIAL_ORIGEM_ROTULO[presencialOrigemCnpj(row)]}</span>` : ""}
            </div>
            <div class="ead-presencial-curso-grade">
              <div><small>Unidade</small><strong>${escaparHTML(presencialRotuloUnidade(row))}</strong></div>
              <div><small>CNPJ da aprovação</small><strong>${escaparHTML(presencialFormatarCnpjPortal(presencialCnpjUnidade(row)))}</strong></div>
              <div><small>CBO</small><strong>${escaparHTML(valorTexto(row.cbo || row.codigo_cbo))}</strong></div>
              <div><small>Protocolo</small><strong>${escaparHTML(valorTexto(row.protocolo || row.numero_protocolo))}</strong></div>
              <div><small>Data de aprovação / protocolo</small><strong>${escaparHTML(presencialFormatarDataPortal(row.data_protocolo || row.data_aprovacao))}</strong></div>
              <div><small>Validade</small><strong>${escaparHTML(presencialFormatarDataPortal(row.validade || row.data_validade))}</strong></div>
              <div><small>Situação da unidade</small><strong>${escaparHTML(valorTexto(row.situacao_unidade, row.unidade_ativa === true ? "Ativa" : "Não informado"))}</strong></div>
              <div class="ead-presencial-disponibilidade">
                <small>Disponibilidade de turma</small>
                <strong class="ead-presencial-status-turma ${presencialStatusTurma(row).status_turma === "turma_aberta" ? "is-aberta" : "is-sem-turma"}">${presencialStatusTurma(row).status_turma === "turma_aberta" ? "Tem turma aberta" : "Não tem turma aberta"}</strong>
                <small>${presencialStatusTurma(row).status_turma === "turma_aberta" ? "Turma aberta nesta unidade física." : "Necessário captar 15 jovens para abrir uma turma."}</small>
                ${currentProfile?.role === "admin" ? `<label class="ead-presencial-admin-turma">Alterar situação<select class="ead-presencial-select-turma" data-presencial-turma="${index}" aria-label="Disponibilidade de turma para ${escaparHTML(row.curso || "curso")}"><option value="sem_turma" ${presencialStatusTurma(row).status_turma !== "turma_aberta" ? "selected" : ""}>Não tem turma aberta</option><option value="turma_aberta" ${presencialStatusTurma(row).status_turma === "turma_aberta" ? "selected" : ""}>Tem turma aberta</option></select></label>` : ""}
              </div>
              ${portaria ? `<div><small>Portaria</small><strong>${escaparHTML(portaria)}</strong></div>` : ""}
              <div class="ead-presencial-endereco"><small>Endereço</small><strong>${escaparHTML(presencialEnderecoExibicao(row))}</strong></div>
              <div class="ead-presencial-protocolo-link"><span class="ead-presencial-link-indisponivel">Verificando PDF cadastrado...</span></div>
            </div>
          </article>
        `;
      }).join("");

      container.innerHTML = `
        <div class="ead-presencial-detalhe-topo">
          <div>
            <h4>${escaparHTML(unidadeCuritiba === "curitiba-centro" ? "Curitiba — Centro" : unidadeCuritiba === "curitiba-sede" ? "Curitiba — Sede" : (nomeUnidade || municipio))} - ${escaparHTML(uf)}</h4>
            <p>${cursoSelecionado ? `Curso pesquisado: ${escaparHTML(cursoSelecionado)} · ` : ""}Cursos presenciais aprovados · Subsede ${escaparHTML(subsede)}</p>
          </div>
          <button type="button" class="ead-mapa-botao" id="ead-presencial-voltar-subsede">← Voltar à pesquisa</button>
        </div>

        <div class="ead-presencial-resumo">
          <span><strong>${registrosExibicao.length.toLocaleString("pt-BR")}</strong> cursos aprovados</span>
          <span><strong>${unidades.size.toLocaleString("pt-BR")}</strong> unidades</span>
        </div>

        ${(() => {
          const proprio = registrosExibicao.filter(r => presencialOrigemCnpj(r) === "proprio").length;
          const sede = registrosExibicao.filter(r => presencialOrigemCnpj(r) === "sede").length;
          if (!sede) return "";
          return `<div class="ead-origem-filtro" role="group" aria-label="Filtrar pelo CNPJ da aprovação">
            <button type="button" class="ativo" data-filtro-origem="">Todos (${registrosExibicao.length})</button>
            <button type="button" data-filtro-origem="proprio">CNPJ próprio da unidade (${proprio})</button>
            <button type="button" data-filtro-origem="sede">CNPJ da sede da subsede (${sede})</button>
          </div>`;
        })()}

        <div class="ead-presencial-lista-cursos">
          ${cursosHtml || '<p class="ead-presencial-vazio">Nenhum curso aprovado encontrado para este município e subsede.</p>'}
        </div>
      `;

      container.querySelectorAll("[data-filtro-origem]").forEach(botao => botao.addEventListener("click", () => {
        const origem = botao.dataset.filtroOrigem;
        container.querySelectorAll("[data-filtro-origem]").forEach(b => b.classList.toggle("ativo", b === botao));
        container.querySelectorAll(".ead-presencial-curso").forEach(card => {
          card.hidden = Boolean(origem) && card.dataset.origemCnpj !== origem;
        });
      }));

      container.querySelectorAll(".ead-presencial-select-turma").forEach(select => {
        const row = registrosExibicao[Number(select.dataset.presencialTurma)];
        select.addEventListener("change", () => presencialSalvarStatusTurma(row, select.value, select));
      });
      presencialVincularGerenciadorProtocolos(registrosExibicao);

      $("ead-presencial-voltar-subsede")?.addEventListener("click", () => {
        if (presencialUltimaBusca) {
          const campoBusca = $("ead-filtro-curso-presencial");
          if (campoBusca) campoBusca.value = presencialUltimaBusca;
          presencialRenderizarBuscaCurso(presencialUltimaBusca);
          return;
        }
        presencialRenderizarListaMunicipiosSubsede(subsede);
      });
    }

    function presencialRenderizarListaMunicipiosSubsede(subsede) {
      const container = $("ead-mapa-detalhes");
      if (!container) return;
      const municipios = presencialAgruparMunicipiosDaSubsede(subsede);
      const totalCursos = municipios.reduce((total, item) => total + item.totalCursosAprovados, 0);

      container.innerHTML = `
        <div class="ead-presencial-detalhe-topo">
          <div>
            <h4>Municípios vinculados à Subsede ${escaparHTML(subsede)}</h4>
            <p>Cursos presenciais aprovados por município.</p>
          </div>
          <span class="ead-presencial-contagem">${municipios.length} encontrados</span>
        </div>
        <div class="ead-presencial-resumo">
          <span><strong>${totalCursos.toLocaleString("pt-BR")}</strong> cursos aprovados</span>
        </div>
        ${municipios.map(item => `
          <article class="ead-presencial-municipio">
            <div class="ead-presencial-municipio-info">
              <strong>${escaparHTML(String(item.rotuloUnidade || item.municipio).replace(new RegExp("\\s*-\\s*" + item.uf + "$", "i"), ""))} - ${escaparHTML(item.uf)}</strong>
              <small>${item.totalCursosAprovados.toLocaleString("pt-BR")} cursos aprovados · ${item.totalUnidades.toLocaleString("pt-BR")} ${item.totalUnidades === 1 ? "unidade" : "unidades"}</small>
              ${presencialResumoOrigem(item.registros || [])}
              ${(item.registrosEndereco || []).slice(0, 4).map(presencialHtmlEndereco).join("")}
            </div>
            <button type="button" class="ead-presencial-consultar"
              data-presencial-municipio="${escaparHTML(item.municipio)}"
              data-presencial-uf="${escaparHTML(item.uf)}"
              data-presencial-subsede="${escaparHTML(subsede)}"
              data-presencial-unidade-curitiba="${escaparHTML(item.identificadorCuritiba || "")}"
              data-presencial-unidade-id="${escaparHTML(item.identificadorUnidade || "")}"
              data-presencial-nome-unidade="${escaparHTML(item.identificadorCuritiba ? "" : (item.nomePolo || ""))}">Consultar</button>
          </article>
        `).join("") || '<p class="ead-presencial-vazio">Nenhum curso aprovado foi encontrado para esta subsede.</p>'}
      `;

      presencialVincularBotoesConsulta();
    }

    function presencialVincularBotoesConsulta() {
      const container = $("ead-mapa-detalhes");
      if (!container) return;

      container.querySelectorAll("[data-presencial-municipio]").forEach(botao => {
        if (botao.dataset.vinculado === "sim") return;
        botao.dataset.vinculado = "sim";
        botao.addEventListener("click", () => {
          presencialRenderizarCursosDoMunicipio(
            botao.dataset.presencialMunicipio,
            botao.dataset.presencialUf,
            botao.dataset.presencialSubsede,
            botao.dataset.presencialUnidadeCuritiba || "",
            botao.dataset.presencialUnidadeId || "",
            botao.dataset.presencialCurso || "",
            botao.dataset.presencialNomeUnidade || ""
          );
        });
      });
    }

    function eadMapaRenderizarDetalhes(r, ponto = null) {
      const container = $("ead-mapa-detalhes");
      if (!container) return;

      if (!r) {
        container.innerHTML = `
          <h4 style="margin:0 0 8px;color:#174a7e;font-size:15px">Visão geral</h4>
          <p style="margin:0;color:#60758b;font-size:13px;line-height:1.6">
            Selecione um município no mapa ou na tabela para consultar seus dados,
            cursos validados, protocolos e municípios próximos em um raio de 50 km.
          </p>
        `;
        return;
      }

      eadDetalheAtual = eadChaveMunicipio(r);
      const potencial = numeroSeguro(r.potencial_cota);
      const distanciaTexto = eadTextoDistancia(r, 1);
      const retaNum = numeroSeguro(r.distancia_reta_km);
      const linkRota = eadLinkRota(r);

      const potencialTexto = potencial === null
        ? valorTexto(r.potencial_cota)
        : potencial.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

      const itens = [
        ["Município", `${valorTexto(r.municipio)} - ${valorTexto(r.uf)}`],
        ["Potencial de cota", potencialTexto],
        ["Ponto mais próximo", valorTexto(r.ponto_mais_proximo)],
        ["UF do ponto", valorTexto(r.uf_ponto)],
        ["Tipo de ponto", valorTexto(r.tipo_ponto)],
        ["Subsede responsável", valorTexto(r.subsede_responsavel)],
        [r.distancia_tipo === "rodovia" ? "Distância por rodovia" : "Distância registrada", distanciaTexto],
        ...(r.distancia_tipo === "rodovia" && retaNum !== null ? [["Distância em linha reta", `${retaNum.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km`]] : []),
        ["Classificação de distância", valorTexto(r.classificacao_distancia)],
        ["Classificação de potencial", valorTexto(r.classificacao_potencial)],
        ["Status do cálculo", valorTexto(r.status_calculo)],
        ["Última atualização", r.atualizado_em ? formatarDataEaD(r.atualizado_em) : "—"]
      ];

      const avisoPonto = ponto
        ? `Ponto localizado no mapa: ${ponto[1]} - ${ponto[2]}.`
        : "Não foi possível localizar uma coordenada correspondente ao ponto informado. A conexão não foi desenhada para evitar indicar um local incorreto.";

      eadMunicipioContexto = String(r.municipio || "");
      eadUfContexto = String(r.uf || "");
      eadSubsedeContexto = String(r.subsede_responsavel || "");

      const secaoCursos = eadHtmlSecaoRegistros(
        "Cursos validados",
        r.cursos_validados,
        "Curso"
      );

      const secaoProtocolos = eadHtmlSecaoRegistros(
        "Protocolos",
        r.protocolos,
        "Protocolo"
      );

      const secaoProximos = eadHtmlMunicipiosProximos(r);

      container.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
          <div>
            <h4 style="margin:0 0 5px;color:#174a7e;font-size:16px">
              ${escaparHTML(valorTexto(r.municipio))} - ${escaparHTML(valorTexto(r.uf))}
            </h4>
            <p style="margin:0;color:#60758b;font-size:12px">
              Detalhes do município selecionado
            </p>
          </div>

          <button type="button" id="ead-mapa-limpar-selecao" class="ead-mapa-botao">
            Ver mapa geral
          </button>
        </div>

        <div class="ead-detalhe-grade">
          ${itens.map(([label, value]) => `
            <div class="ead-detalhe-item">
              <span class="ead-detalhe-label">${escaparHTML(label)}</span>
              <span class="ead-detalhe-valor">${escaparHTML(value)}</span>
            </div>
          `).join("")}
        </div>

        <p style="font-size:12px;line-height:1.5;color:#60758b;margin:12px 0 0">
          ${escaparHTML(avisoPonto)}
          ${!EAD_RODOVIA_ATIVA
            ? "A distância apresentada é a registrada na base e não representa necessariamente uma distância rodoviária."
            : r.distancia_tipo === "rodovia"
              ? "A distância é por rodovia (trajeto de carro até a unidade mais próxima pela estrada)."
              : "A distância por rodovia deste município ainda não foi calculada: o valor mostrado é em linha reta."}
          ${linkRota ? `<button type="button" class="ead-rota-link" data-ead-ver-rota>🗺 Ver rota no mapa</button>
            <a class="ead-rota-google" href="${escaparHTML(linkRota)}" target="_blank" rel="noopener">abrir no Google Maps ↗</a>` : ""}
        </p>

        ${secaoCursos}
        ${secaoProtocolos}
        ${secaoProximos}
        ${presencialRenderizarBlocoSubsede(r, ponto)}
      `;

      eadVincularGerenciadorProtocolos();
      container.querySelector("[data-ead-ver-rota]")?.addEventListener("click", eadMapaFocarRota);

      const limpar = $("ead-mapa-limpar-selecao");

      if (limpar) {
        limpar.addEventListener("click", () => {
          if ($("ead-filtro-municipio")) {
            $("ead-filtro-municipio").value = "";
          }

          eadPaginaAtual = 1;
          renderizarAnaliseEaD();
        });
      }

      eadMapaVincularBotoesProximos();
      presencialVincularBotoesConsulta();
    }

    // ==================================================
    // EaD — SELEÇÃO E DESTAQUE NO MAPA
    // ==================================================

    function eadMapaLimparSelecao() {
      if (eadMapaCamadaSelecao) eadMapaCamadaSelecao.clearLayers();
      if (eadMapaCamadaRota && eadMapa) { eadMapa.removeLayer(eadMapaCamadaRota); eadMapaCamadaRota = null; eadRotaAtual = null; }

      if (eadMapaLinhaConexao && eadMapa) {
        eadMapa.removeLayer(eadMapaLinhaConexao);
        eadMapaLinhaConexao = null;
      }
    }

    function eadMapaSelecionarMunicipio(r, ajustarEnquadramento = true) {
      if (!eadMapa || !eadMapaCamadaSelecao) return;

      eadMapaLimparSelecao();

      if (!r || !eadMapaCoordenadasValidas(r)) {
        eadMapaRenderizarDetalhes(r, null);
        return;
      }

      const lat = numeroSeguro(r.latitude_municipio);
      const lng = numeroSeguro(r.longitude_municipio);
      const coordenadaMunicipio = [lat, lng];
      let ponto = eadMapaEncontrarPonto(r);

      const coordenadasEnquadramento = [coordenadaMunicipio];

      // Marcador do município selecionado.
      const marcadorMunicipio = window.L.marker(coordenadaMunicipio, {
        icon: eadMapaIcone("#174a7e", true),
        zIndexOffset: 1200,
        title: `Selecionado: ${r.municipio} - ${r.uf}`
      });

      marcadorMunicipio.bindPopup(eadMapaPopupMunicipio(r));
      marcadorMunicipio.addTo(eadMapaCamadaSelecao);

      // Marca todos os municípios próximos com cursos validados.
      const proximos = eadMapaObterMunicipiosProximos(r);

      proximos.forEach(item => {
        const vizinho = item.registro;

        const coordenadaVizinho = [
          numeroSeguro(vizinho.latitude_municipio),
          numeroSeguro(vizinho.longitude_municipio)
        ];

        const distanciaTexto = item.distanciaProximidadeKm.toLocaleString("pt-BR", {
          minimumFractionDigits: 1,
          maximumFractionDigits: 2
        });

        const quantidadeCursos = eadCursosValidados(vizinho).length;

        const marcadorVizinho = window.L.marker(coordenadaVizinho, {
          icon: eadMapaIcone("#159b83"),
          zIndexOffset: 700,
          title: `${vizinho.municipio} - ${vizinho.uf}: ${distanciaTexto} km`
        });

        marcadorVizinho.bindPopup(`
          <div class="ead-popup-titulo">
            ${escaparHTML(vizinho.municipio)} - ${escaparHTML(vizinho.uf)}
          </div>
          <div class="ead-popup-linha">
            <strong>Distância ${item.porRodovia ? "por rodovia" : "em linha reta"}:</strong> ${distanciaTexto} km
          </div>
          <div class="ead-popup-linha">
            <strong>Cursos validados:</strong> ${quantidadeCursos}
          </div>
          <button
            type="button"
            class="ead-mapa-botao"
            data-ead-mapa-vizinho="${escaparHTML(eadChaveMunicipio(vizinho))}"
            style="margin-top:8px"
          >
            Consultar município
          </button>
        `);

        marcadorVizinho.on("popupopen", evento => {
          const popupElement = evento.popup.getElement();
          const botao = popupElement?.querySelector("[data-ead-mapa-vizinho]");

          if (!botao || botao.dataset.eventoVinculado === "sim") return;
          botao.dataset.eventoVinculado = "sim";

          botao.addEventListener("click", () => {
            const chave = botao.dataset.eadMapaVizinho;
            const registro = eadRegistros.find(x => eadChaveMunicipio(x) === chave);
            if (!registro) return;

            if ($("ead-filtro-municipio")) {
              $("ead-filtro-municipio").value = registro.municipio || "";
            }

            ["ead-filtro-uf", "ead-filtro-distancia", "ead-filtro-potencial"].forEach(id => {
              if ($(id)) $(id).value = "";
            });

            eadPaginaAtual = 1;
            renderizarAnaliseEaD();
          });
        });

        marcadorVizinho.addTo(eadMapaCamadaSelecao);
        coordenadasEnquadramento.push(coordenadaVizinho);
      });

      // Destaca o ponto de atendimento registrado, se for possível identificá-lo.
      // Com a distância por rodovia, o ponto é a unidade mais próxima pela estrada.
      if (numeroSeguro(r.ponto_latitude) !== null && numeroSeguro(r.ponto_longitude) !== null) {
        const achado = eadMapaEncontrarPonto(r);
        ponto = [achado?.[0] || r.tipo_ponto || "SUBSEDE", r.ponto_mais_proximo, r.uf_ponto, achado?.[3] || r.subsede_responsavel || "", numeroSeguro(r.ponto_latitude), numeroSeguro(r.ponto_longitude)];
      }
      if (ponto) {
        const coordenadaPonto = [ponto[4], ponto[5]];
        const corPonto = ponto[0] === "SUBSEDE" ? "#16835b" : "#e58a22";

        const marcadorPonto = window.L.marker(coordenadaPonto, {
          icon: eadMapaIcone(corPonto, true),
          zIndexOffset: 900,
          title: `${ponto[0]} mais próximo: ${ponto[1]} - ${ponto[2]}`
        });

        marcadorPonto.bindPopup(`
          <div class="ead-popup-titulo">${escaparHTML(ponto[1])} - ${escaparHTML(ponto[2])}</div>
          <div class="ead-popup-linha"><strong>Tipo:</strong> ${escaparHTML(ponto[0])}</div>
          <div class="ead-popup-linha"><strong>Subsede:</strong> ${escaparHTML(ponto[3])}</div>
          <div style="margin-top:6px;font-size:11px;color:#60758b">
            Coordenada aproximada do município do ponto de atendimento.
          </div>
        `);

        marcadorPonto.addTo(eadMapaCamadaSelecao);

        eadMapaDesenharRota(r, coordenadaMunicipio, coordenadaPonto);

        eadMapaLinhaConexao = window.L.polyline(
          [coordenadaMunicipio, coordenadaPonto],
          {
            color: "#174a7e",
            weight: 3,
            opacity: 0.9,
            dashArray: "8 7",
            lineCap: "round"
          }
        ).addTo(eadMapa);

        coordenadasEnquadramento.push(coordenadaPonto);
      }

      eadMapaRenderizarDetalhes(r, ponto);
      eadMapaUltimaSelecao = eadChaveMunicipio(r);

      if (ajustarEnquadramento) {
        const bounds = window.L.latLngBounds(coordenadasEnquadramento);

        if (bounds.isValid()) {
          eadMapa.fitBounds(bounds.pad(0.18), {
            maxZoom: proximos.length ? 9 : (ponto ? 9 : 10),
            animate: true
          });
        }

        if (coordenadasEnquadramento.length === 1) {
          eadMapa.setView(coordenadaMunicipio, 8, { animate: true });
        }
      }

      marcadorMunicipio.openPopup();
    }

    function eadMapaObterSelecao(registros) {
      const texto = normalize($("ead-filtro-municipio")?.value || "");
      if (!texto) return null;

      const todos = eadRegistros.length ? eadRegistros : registros;

      const exatos = todos.filter(r => normalize(r.municipio) === texto);

      if (exatos.length === 1) return exatos[0];

      const correspondencias = todos.filter(r =>
        normalize(r.municipio).includes(texto)
      );

      if (correspondencias.length === 1) return correspondencias[0];

      return null;
    }

    // ==================================================
    // EaD — ATUALIZAÇÃO DO MAPA
    // ==================================================

    // Coordenada da unidade presencial: usa a da linha; se não tiver, usa a do município
    // (pontos de atendimento GERAR ou a base EaD). Assim toda unidade aparece no mapa.
    function presencialCoordenadas(row) {
      const lat = numeroSeguro(row?.latitude), lng = numeroSeguro(row?.longitude);
      if (lat !== null && lng !== null) return [lat, lng];
      const mun = normalize(row?.municipio || ""), uf = String(row?.uf || "").toUpperCase();
      if (!mun) return null;
      const ponto = EAD_MAPA_PONTOS.find(p => normalize(p[1]) === mun && (!uf || p[2] === uf));
      if (ponto) return [ponto[4], ponto[5]];
      const ead = eadRegistros.find(r => normalize(r.municipio) === mun && (!uf || String(r.uf || "").toUpperCase() === uf));
      const la = numeroSeguro(ead?.latitude_municipio), lo = numeroSeguro(ead?.longitude_municipio);
      return la !== null && lo !== null ? [la, lo] : null;
    }

    // Agrupa as linhas presenciais por unidade física (mesma chave do mapa).
    function presencialUnidadesAgrupadas(registrosPresenciais) {
      const porUnidade = new Map();
      (registrosPresenciais || []).forEach(row => {
        const key = presencialChaveUnidade(row);
        if (!key) return;
        if (!porUnidade.has(key)) porUnidade.set(key, { key, row, cursos: new Set(), rows: [] });
        const item = porUnidade.get(key);
        if (row.curso) item.cursos.add(String(row.curso).trim());
        item.rows.push(row);
      });
      porUnidade.forEach(item => {
        // cursos aprovados DIFERENTES (o mesmo curso pode estar aprovado no CNPJ da unidade e no da sede)
        item.aprovados = new Set(presencialRegistrosAprovados(item.rows).map(r => normalize(r.curso)).filter(Boolean)).size;
        item.coord = presencialCoordenadas(item.row);
        item.ativa = item.row.unidade_ativa === true || normalize(item.row.situacao_unidade || "") === "ativa";
      });
      const situacao = $("ead-filtro-situacao-presencial")?.value || "";
      return [...porUnidade.values()].filter(u => situacao !== "aprovados" || u.aprovados > 0);
    }

    // Ícone da unidade presencial: bolinha com o número de cursos aprovados.
    function presencialIconeUnidade(cor, numero) {
      const t = 26;
      return window.L.divIcon({
        className: "ead-mapa-icone",
        html: `<div style="width:${t}px;height:${t}px;border:2px solid #fff;border-radius:50%;background:${cor};box-shadow:0 2px 9px rgba(15,45,75,.4);display:flex;align-items:center;justify-content:center;color:#fff;font:800 11px Manrope,Arial,sans-serif">${numero}</div>`,
        iconSize: [t + 4, t + 4], iconAnchor: [(t + 4) / 2, (t + 4) / 2], popupAnchor: [0, -(t + 4) / 2]
      });
    }
    const presencialMarcadoresPorChave = new Map();

    async function atualizarMapaEaD(registros, registrosPresenciais = presencialGeoRegistros) {
      const painel = eadMapaPrepararElemento();
      if (!painel) return;

      const aviso = $("ead-mapa-aviso");
      // Não usar registrosEaD (filtrados por distância/potencial) para desenhar
      // os pontos: isso escondia municípios inteiros do mapa quando esses filtros
      // estavam selecionados. Os indicadores e a tabela continuam filtrados.
      const registrosCompletosMapa = obterRegistrosEaDParaMapa();

      try {
        await eadMapaCarregarLeaflet();

        const container = $("ead-mapa-canvas");
        if (!container) return;

        if (!eadMapa) {
          eadMapa = window.L.map(container, {
            scrollWheelZoom: false
          }).setView([-25.5, -50.5], 6);

          window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 18,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
          }).addTo(eadMapa);

          eadMapaMarcadoresMunicipios = window.L.featureGroup().addTo(eadMapa);
          eadMapaMarcadoresAtendimento = window.L.featureGroup().addTo(eadMapa);
          eadMapaMarcadoresPresencial = window.L.featureGroup().addTo(eadMapa);
          eadMapaCamadaSelecao = window.L.featureGroup().addTo(eadMapa);

          eadMapaAdicionarPontosAtendimento();

          setTimeout(() => eadMapa?.invalidateSize(), 150);
        }

        eadMapaMarcadoresMunicipios.clearLayers();
        if (eadMapaMarcadoresPresencial) eadMapaMarcadoresPresencial.clearLayers();

        const modoFonte = $("ead-filtro-fonte")?.value || "ead";
        const mostrarEaD = modoFonte === "ead" || modoFonte === "todos";
        const mostrarPresencial = modoFonte === "presencial" || modoFonte === "todos";

        presencialMarcadoresPorChave.clear();
        // No modo Presencial, os pontos de atendimento EaD saem do mapa (só ficam as unidades).
        if (eadMapaMarcadoresAtendimento) {
          if (modoFonte === "presencial") { if (eadMapa.hasLayer(eadMapaMarcadoresAtendimento)) eadMapa.removeLayer(eadMapaMarcadoresAtendimento); }
          else if (!eadMapa.hasLayer(eadMapaMarcadoresAtendimento)) eadMapaMarcadoresAtendimento.addTo(eadMapa);
        }
        if (mostrarPresencial && eadMapaMarcadoresPresencial) {
          const porUnidade = new Map();
          presencialUnidadesAgrupadas(registrosPresenciais).forEach(item => {
            if (!item.coord) return;
            item.row = { ...item.row, latitude: item.coord[0], longitude: item.coord[1] };
            porUnidade.set(item.key, item);
          });

          // Se Sede e Centro compartilharem a mesma coordenada municipal,
          // desloca os pinos alguns pixels em círculo para que ambos possam ser clicados.
          const unidadesPorCoordenada = new Map();
          porUnidade.forEach(item => {
            const baseLat = numeroSeguro(item.row.latitude);
            const baseLng = numeroSeguro(item.row.longitude);
            const chaveCoordenada = `${baseLat.toFixed(5)}|${baseLng.toFixed(5)}`;
            if (!unidadesPorCoordenada.has(chaveCoordenada)) unidadesPorCoordenada.set(chaveCoordenada, []);
            unidadesPorCoordenada.get(chaveCoordenada).push(item);
          });

          porUnidade.forEach(({ row, cursos, rows }) => {
            const baseLat = numeroSeguro(row.latitude);
            const baseLng = numeroSeguro(row.longitude);
            const chaveCoordenada = `${baseLat.toFixed(5)}|${baseLng.toFixed(5)}`;
            const grupoMesmoPonto = unidadesPorCoordenada.get(chaveCoordenada) || [];
            const indiceNoPonto = grupoMesmoPonto.findIndex(item => item.row === row);
            const deslocamento = grupoMesmoPonto.length > 1 ? 0.00042 : 0;
            const angulo = (2 * Math.PI * Math.max(0, indiceNoPonto)) / Math.max(1, grupoMesmoPonto.length);
            const lat = baseLat + Math.sin(angulo) * deslocamento;
            const lng = baseLng + Math.cos(angulo) * deslocamento;
            const situacaoUnidade = normalize(row.situacao_unidade || "");
            const ativa = row.unidade_ativa === true || situacaoUnidade === "ativa";
            const itemUnidade = porUnidade.get(presencialChaveUnidade(row)) || {};
            const qtdAprov = itemUnidade.aprovados || 0;
            const cor = !ativa ? "#c62828" : qtdAprov > 0 ? "#16835b" : "#d48a1a";
            const nomeOriginalUnidade = row.nome_unidade || row.unidade || row.nome || "";
            const nomeNormalizadoUnidade = normalize(nomeOriginalUnidade);
            const nome = (normalize(row.municipio || "") === "curitiba" &&
              (nomeNormalizadoUnidade.includes("centro") || nomeNormalizadoUnidade.includes("sede")))
              ? `Curitiba - ${nomeNormalizadoUnidade.includes("centro") ? "Centro" : "Sede"}`
              : (nomeOriginalUnidade || row.subsede || `${row.municipio || "Unidade"} - ${row.uf || ""}`);
            const endereco = row.endereco || "Endereço não informado";
            const escape = value => String(value ?? "").replace(/[&<>\\"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;","\\":"&#92;","\"":"&quot;","'":"&#39;"}[ch]));
            const popup = `<div class="ead-popup-titulo">${escape(nome)}</div>` +
              `<div class="ead-popup-linha"><strong>Situação:</strong> ${ativa ? "✅ Unidade ativa" : "🚫 UNIDADE FECHADA"}</div>` +
              `<div class="ead-popup-linha"><strong>Município:</strong> ${escape(row.municipio)} - ${escape(row.uf)}</div>` +
              `<div class="ead-popup-linha"><strong>Endereço:</strong> ${escape(endereco)}</div>` +
              `<div class="ead-popup-linha"><strong>Sub-sede:</strong> ${escape(row.subsede || "Não informado")}</div>` +
              `<div class="ead-popup-linha"><strong>Cursos aprovados:</strong> ${qtdAprov} de ${cursos.size || rows.length}</div>` +
              `<div class="ead-popup-linha" style="margin-top:7px;color:#60758b">Clique no marcador para consultar os cursos e protocolos.</div>`;
            const marker = window.L.marker([lat, lng], { icon: presencialIconeUnidade(cor, qtdAprov), title: `${nome} — ${qtdAprov} curso(s) aprovado(s) — ${ativa ? "Ativa" : "Fechada"}` });
            presencialMarcadoresPorChave.set(presencialChaveUnidade(row), marker);
            marker.bindPopup(popup);
            // Clique na unidade: abre a visualização "clássica" dos cursos aprovados
            // (cartões com CNPJ da aprovação, turma, protocolo e botão de PDF).
            marker.on("click", () => {
              presencialUltimaBusca = "";
              presencialRenderizarCursosDoMunicipio(row.municipio, row.uf, row.subsede,
                presencialIdentificadorUnidadeCuritiba(row), presencialIdentificadorAgrupamento(row));
              $("ead-mapa-detalhes")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            });
            marker.addTo(eadMapaMarcadoresPresencial);
          });
        }

        if (!mostrarEaD) eadMapaMarcadoresMunicipios.clearLayers();

        const selecao = mostrarEaD ? eadMapaObterSelecao(registrosCompletosMapa) : null;
        const proximos = selecao ? eadMapaObterMunicipiosProximos(selecao) : [];

        // Com um município selecionado, mantemos no mapa os municípios filtrados,
        // o município selecionado e os municípios próximos com cursos validados.
        const mapaPorChave = new Map();

        if (mostrarEaD) registrosCompletosMapa.forEach(r => mapaPorChave.set(eadChaveMunicipio(r), r));

        if (selecao) {
          mapaPorChave.set(eadChaveMunicipio(selecao), selecao);

          proximos.forEach(item => {
            mapaPorChave.set(eadChaveMunicipio(item.registro), item.registro);
          });
        }

        const registrosMapa = [...mapaPorChave.values()];
        let validos = 0;

        registrosMapa.forEach(r => {
          if (!eadMapaCoordenadasValidas(r)) return;

          const lat = numeroSeguro(r.latitude_municipio);
          const lng = numeroSeguro(r.longitude_municipio);
          const chave = eadChaveMunicipio(r);
          const ehSelecionado = selecao && chave === eadChaveMunicipio(selecao);
          const ehProximoComCurso = selecao && proximos.some(
            item => eadChaveMunicipio(item.registro) === chave
          );

          const cor = ehSelecionado
            ? "#174a7e"
            : ehProximoComCurso
              ? "#159b83"
              : "#2474c7";

          const marcador = window.L.marker([lat, lng], {
            icon: eadMapaIcone(cor, Boolean(ehSelecionado)),
            title: `${r.municipio || "Município"} - ${r.uf || ""}`
          });

          marcador.bindPopup(eadMapaPopupMunicipio(r));

          marcador.on("click", () => {
            if ($("ead-filtro-municipio")) {
              $("ead-filtro-municipio").value = r.municipio || "";
            }

            ["ead-filtro-uf", "ead-filtro-distancia", "ead-filtro-potencial"].forEach(id => {
              if ($(id)) $(id).value = "";
            });

            eadPaginaAtual = 1;
            renderizarAnaliseEaD();
          });

          marcador.addTo(eadMapaMarcadoresMunicipios);
          validos++;
        });

        if (selecao) {
          eadMapaSelecionarMunicipio(selecao, true);

          if (aviso) {
            aviso.textContent =
              `Selecionado: ${selecao.municipio} - ${selecao.uf}. ` +
              `${proximos.length} município(s) com cursos validados encontrados em até ` +
              `${EAD_RAIO_PROXIMIDADE_KM} km${EAD_RODOVIA_ATIVA ? "" : " em linha reta"}. ` +
              "Clique nos marcadores ou nos botões de consulta para abrir os detalhes.";
          }
        } else {
          eadMapaLimparSelecao();
          eadMapaUltimaSelecao = "";
          eadMapaRenderizarDetalhes(null);

          const pontosVisiveis = eadMapaMarcadoresMunicipios.getLayers().length;
          const pontosPresenciais = eadMapaMarcadoresPresencial?.getLayers().length || 0;
          const todosPontos = eadMapaMarcadoresAtendimento.getLayers().length;

          if (pontosPresenciais > 0 && (modoFonte === "presencial" || modoFonte === "todos") && pontosVisiveis === 0) {
            const bounds = eadMapaMarcadoresPresencial.getBounds();
            if (bounds.isValid()) eadMapa.fitBounds(bounds.pad(0.08), { maxZoom: 14, animate: true });
          } else if (pontosVisiveis > 0) {
            const bounds = eadMapaMarcadoresMunicipios.getBounds();

            if (bounds.isValid()) {
              eadMapa.fitBounds(bounds.pad(0.08), {
                maxZoom: 7,
                animate: true
              });
            }
          } else if (todosPontos > 0) {
            const bounds = eadMapaMarcadoresAtendimento.getBounds();

            if (bounds.isValid()) {
              eadMapa.fitBounds(bounds.pad(0.08), {
                maxZoom: 7,
                animate: true
              });
            }
          } else {
            eadMapa.setView([-25.5, -50.5], 6);
          }

          if (aviso) {
            aviso.textContent =
              `${mostrarEaD ? validos.toLocaleString("pt-BR") + " municípios EaD (sem restringir por distância/potencial)" : "EaD oculto"} no mapa. ` +
              `${mostrarPresencial ? (eadMapaMarcadoresPresencial?.getLayers().length || 0) + " unidades presenciais" : "Presencial oculto"}. ` +
              `${todosPontos} pontos de atendimento EaD aproximados. ` +
              (modoFonte === "presencial" ? "Clique nos marcadores presenciais para ver endereço, situação e cursos da unidade." : "Digite ou selecione um município para consultar os detalhes EaD.");
          }
        }

        setTimeout(() => eadMapa?.invalidateSize(), 100);
      } catch (error) {
        console.error("Erro ao carregar mapa EaD:", error);

        if (aviso) {
          aviso.textContent = "Não foi possível carregar o mapa. Confira a conexão e tente atualizar a página.";
        }
      }
    }

    function destruirMapaEaD() {
      if (eadMapa) {
        eadMapa.remove();
      }

      eadMapa = null;
      eadMapaMarcadoresMunicipios = null;
      eadMapaMarcadoresAtendimento = null;
      eadMapaMarcadoresPresencial = null;
      eadMapaCamadaSelecao = null;
      eadMapaLinhaConexao = null;
      eadMapaCarregamento = null;
      eadMapaPreparado = false;
      eadMapaUltimaSelecao = "";

      const painel = $("ead-mapa-painel");
      if (painel) painel.remove();

      const style = $("ead-mapa-estilos");
      if (style) style.remove();
    }

    // ==================================================
    // EaD — INDICADORES, MAPA E TABELA
    // ==================================================

    // ==================================================
    // PROTOCOLOS SEM PDF — aviso para Presencial e EaD
    // ==================================================
    let protocolosPendAba = "presencial";
    let protocolosPendAberto = false;

    function protocoloTemPdf(row) {
      return Boolean(presencialDocumentoDoRegistro(row)?.storage_path || presencialLinkProtocolo(row));
    }

    function protocolosPendentes() {
      // Presencial: cada curso aprovado (por unidade e CNPJ da aprovação) sem PDF
      const unicos = new Map();
      presencialRegistrosAprovados().forEach(row => {
        const k = presencialChaveCursoUnico(row);
        if (!unicos.has(k)) unicos.set(k, row);
      });
      const presencial = [...unicos.values()].filter(row => !protocoloTemPdf(row));
      // EaD: cursos validados de cada município sem PDF
      const ead = [];
      eadRegistros.forEach(r => {
        const vistos = new Set();
        eadConverterLista(r.cursos_validados).filter(eadRegistroTemInformacao).forEach((item, i) => {
          const key = eadChaveDocumento(item, r.municipio, r.uf, i);
          if (vistos.has(key)) return;
          vistos.add(key);
          const obj = item && typeof item === "object" ? item : { curso: String(item) };
          const row = { ...obj, curso: obj.curso || obj.nome_curso || obj.curso_nome || String(item),
            protocolo: obj.protocolo || obj.numero_protocolo || obj.numero || "",
            _protocolo_key: key, _document_origin: "ead", municipio: r.municipio, uf: r.uf,
            subsede: r.subsede_responsavel || "", subsede_responsavel: r.subsede_responsavel || "" };
          if (!protocoloTemPdf(row)) ead.push(row);
        });
      });
      return { presencial, ead };
    }

    let protocolosPendBusca = "";
    let protocolosPendSubsede = "";
    const protocolosPendAbertos = new Set();

    // Estilo do aviso vem junto com o script (funciona mesmo se o style.css estiver em cache).
    function protocolosGarantirEstilo() {
      if (document.getElementById("ead-pend-css")) return;
      const st = document.createElement("style");
      st.id = "ead-pend-css";
      st.textContent = `
        .ead-pend-painel{margin:16px 0 0;font-family:inherit}
        .ead-pend-ok{padding:12px 16px;border-radius:14px;background:#eaf7f0;border:1px solid #bfe7d4;color:#16835b;font-weight:700;font-size:13.5px}
        .ead-pend-barra{width:100%;display:flex;justify-content:space-between;align-items:center;gap:14px;padding:14px 18px;border:1px solid #f1d39a;border-radius:14px;background:linear-gradient(90deg,#fff6e3,#fffbf2);color:#7a4b00;font:inherit;font-size:14px;cursor:pointer;text-align:left;box-shadow:0 4px 14px rgba(160,110,20,.08)}
        .ead-pend-barra b{font-size:22px;color:#b25e00;margin-right:6px}
        .ead-pend-barra .ead-pend-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
        .ead-pend-chip{display:inline-block;padding:3px 10px;border-radius:999px;background:#fff;border:1px solid #f1d39a;font-size:12px;font-weight:800;color:#8a5200}
        .ead-pend-seta{font-weight:800;white-space:nowrap;padding:8px 14px;border-radius:10px;background:#b25e00;color:#fff;font-size:12.5px}
        .ead-pend-corpo{margin-top:10px;padding:16px;border:1px solid #e6edf5;border-radius:14px;background:#fff;box-shadow:0 8px 24px rgba(20,65,110,.06)}
        .ead-pend-corpo[hidden]{display:none}
        .ead-pend-topo{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
        .ead-pend-abas{display:inline-flex;gap:4px;padding:4px;border-radius:12px;background:#eef3f9}
        .ead-pend-abas button{width:auto;padding:8px 16px;border:0;border-radius:9px;background:transparent;color:#5b6b80;font:inherit;font-size:13px;font-weight:800;cursor:pointer}
        .ead-pend-abas button.ativo{background:#174a7e;color:#fff;box-shadow:0 3px 10px rgba(23,74,126,.2)}
        .ead-pend-topo input,.ead-pend-topo select{width:auto;min-width:200px;padding:9px 12px;border:1px solid #d8e5f3;border-radius:10px;font:inherit;font-size:13px;background:#fff}
        .ead-pend-topo small{color:#6b7a8f;font-size:12px}
        .ead-pend-grupos{display:grid;gap:10px;max-height:620px;overflow:auto;padding-right:4px}
        .ead-pend-grupo{border:1px solid #e1e9f3;border-radius:12px;background:#f9fbfe;overflow:hidden}
        .ead-pend-grupo>summary{list-style:none;display:flex;align-items:center;gap:10px;padding:12px 14px;cursor:pointer}
        .ead-pend-grupo>summary::-webkit-details-marker{display:none}
        .ead-pend-grupo>summary::after{content:"▾";margin-left:auto;color:#6b7a8f;transition:transform .15s}
        .ead-pend-grupo[open]>summary::after{transform:rotate(180deg)}
        .ead-pend-qtd{min-width:30px;height:30px;padding:0 6px;border-radius:15px;background:#d48a1a;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:900;font-size:12.5px}
        .ead-pend-nome{display:grid;gap:1px}
        .ead-pend-nome strong{font-size:14px;color:#17365d}
        .ead-pend-nome small{font-size:12px;color:#6b7a8f}
        .ead-pend-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:8px;padding:0 14px 14px}
        .ead-pend-card{display:flex;flex-direction:column;justify-content:space-between;gap:8px;padding:11px 12px;border:1px solid #e6edf5;border-radius:10px;background:#fff}
        .ead-pend-card strong{font-size:13px;color:#17365d;line-height:1.3}
        .ead-pend-card small{font-size:11.5px;color:#6b7a8f;line-height:1.4}
        .ead-pend-acoes{display:flex;gap:6px;flex-wrap:wrap}
        .ead-pend-acoes button{width:auto;padding:6px 11px;border-radius:8px;font:inherit;font-size:12px;font-weight:800;cursor:pointer}
        .ead-pend-acoes .ead-pend-ver{border:1px solid #cfe0f2;background:#fff;color:#174a7e}
        .ead-pend-acoes .ead-pend-add{border:0;background:#174a7e;color:#fff}
        .ead-pend-acoes button:hover{filter:brightness(.95)}
        .ead-pend-vazio{color:#6b7a8f;font-size:13px;padding:8px}
      `;
      document.head.appendChild(st);
    }

    function protocolosRenderizarPendencias() {
      const mapa = eadMapaPrepararElemento();
      if (!mapa) return;
      protocolosGarantirEstilo();
      let painel = $("ead-protocolos-pendentes");
      if (!painel) {
        painel = document.createElement("section");
        painel.id = "ead-protocolos-pendentes";
        painel.className = "ead-pend-painel";
        mapa.insertAdjacentElement("beforebegin", painel);
      }
      const { presencial, ead } = protocolosPendentes();
      const total = presencial.length + ead.length;
      const badge = $("ead-badge");
      if (badge) { badge.hidden = !total; badge.textContent = total > 99 ? "99+" : String(total); badge.title = `${total} curso(s) aprovado(s) sem PDF do protocolo`; }
      if (!total) { painel.innerHTML = `<div class="ead-pend-ok">✅ Todos os cursos aprovados (Presencial e EaD) já têm o PDF do protocolo.</div>`; return; }

      const admin = currentProfile?.role === "admin";
      const ehEaD = protocolosPendAba === "ead";
      const esc = v => escaparHTML(String(v ?? ""));
      const busca = normalize(protocolosPendBusca);
      const base = ehEaD ? ead : presencial;
      const subsedes = [...new Set(base.map(r => r.subsede || "Sem subsede"))].sort((a, b) => a.localeCompare(b, "pt-BR"));
      if (protocolosPendSubsede && !subsedes.includes(protocolosPendSubsede)) protocolosPendSubsede = "";
      const lista = base.filter(r =>
        (!protocolosPendSubsede || (r.subsede || "Sem subsede") === protocolosPendSubsede) &&
        (!busca || [r.curso, r.protocolo, r.municipio, r.nome_unidade, r.subsede].some(v => normalize(v).includes(busca))));

      const grupos = new Map();
      lista.forEach(row => {
        const titulo = ehEaD ? `${row.municipio} - ${row.uf}` : (row.nome_unidade || row.municipio);
        const sub = ehEaD ? (row.subsede || "Sem subsede") : `${row.municipio} - ${row.uf} · Subsede ${row.subsede || "—"}`;
        const g = `${row.subsede || ""}|||${titulo}|||${sub}`;
        if (!grupos.has(g)) grupos.set(g, []);
        grupos.get(g).push(row);
      });
      const chaves = [...grupos.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));
      window.__pendRows = [];

      // contagem por subsede para os chips da barra
      const porSub = {};
      [...presencial, ...ead].forEach(r => { const s = r.subsede || "Sem subsede"; porSub[s] = (porSub[s] || 0) + 1; });
      const topSubs = Object.entries(porSub).sort((a, b) => b[1] - a[1]).slice(0, 5);

      painel.innerHTML = `
        <button type="button" class="ead-pend-barra" data-pend-toggle>
          <span>
            <span>🔔 <b>${total.toLocaleString("pt-BR")}</b><strong>curso(s) aprovado(s) sem o PDF do protocolo</strong></span>
            <span class="ead-pend-chips">
              <span class="ead-pend-chip">Presencial ${presencial.length.toLocaleString("pt-BR")}</span>
              <span class="ead-pend-chip">EaD ${ead.length.toLocaleString("pt-BR")}</span>
              ${topSubs.map(([s, n]) => `<span class="ead-pend-chip" style="background:#fff8ea">${esc(s)}: ${n}</span>`).join("")}
            </span>
          </span>
          <span class="ead-pend-seta">${protocolosPendAberto ? "Fechar ▲" : "Ver lista ▼"}</span>
        </button>
        <div class="ead-pend-corpo" ${protocolosPendAberto ? "" : "hidden"}>
          <div class="ead-pend-topo">
            <div class="ead-pend-abas">
              <button type="button" data-pend-aba="presencial" class="${!ehEaD ? "ativo" : ""}">Presencial (${presencial.length})</button>
              <button type="button" data-pend-aba="ead" class="${ehEaD ? "ativo" : ""}">EaD (${ead.length})</button>
            </div>
            <select data-pend-sub><option value="">Todas as subsedes</option>${subsedes.map(s => `<option ${s === protocolosPendSubsede ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
            <input type="search" data-pend-busca placeholder="Buscar curso, protocolo ou cidade…" value="${esc(protocolosPendBusca)}">
            <small>${lista.length.toLocaleString("pt-BR")} curso(s) em ${chaves.length} ${ehEaD ? "município(s)" : "unidade(s)"}${admin ? "" : " · só administradores adicionam o PDF (avise a GERAR)"}</small>
          </div>
          <div class="ead-pend-grupos">
          ${chaves.map((g, gi) => {
            const [, titulo, sub] = g.split("|||");
            const rows = grupos.get(g).sort((a, b) => String(a.curso).localeCompare(String(b.curso), "pt-BR"));
            const aberto = protocolosPendAbertos.has(g) || (chaves.length === 1) || (busca && gi < 3);
            return `<details class="ead-pend-grupo" data-pend-grupo="${esc(g)}" ${aberto ? "open" : ""}>
              <summary><span class="ead-pend-qtd">${rows.length}</span>
                <span class="ead-pend-nome"><strong>${esc(titulo)}</strong><small>${esc(sub)}</small></span></summary>
              <div class="ead-pend-cards">${rows.map(row => {
                const i = window.__pendRows.push(row) - 1;
                const cnpj = !ehEaD && row.cnpj ? presencialFormatarCnpjPortal(presencialCnpjUnidade(row)) : "";
                return `<div class="ead-pend-card">
                  <div><strong>${esc(row.curso || "Curso")}</strong><br>
                  <small>${row.protocolo ? "Protocolo " + esc(row.protocolo) : "Sem número de protocolo"}${cnpj ? "<br>CNPJ " + esc(cnpj) : ""}</small></div>
                  <div class="ead-pend-acoes">
                    ${!ehEaD ? `<button type="button" class="ead-pend-ver" data-pend-ver="${i}">Ver unidade</button>` : ""}
                    ${admin ? `<button type="button" class="ead-pend-add" data-pend-add="${i}">+ Adicionar PDF</button>` : ""}
                  </div></div>`;
              }).join("")}</div></details>`;
          }).join("") || `<p class="ead-pend-vazio">Nada encontrado com essa busca.</p>`}
          </div>
        </div>`;
      painel.querySelector("[data-pend-toggle]")?.addEventListener("click", () => { protocolosPendAberto = !protocolosPendAberto; protocolosRenderizarPendencias(); });
      painel.querySelectorAll("[data-pend-aba]").forEach(b => b.addEventListener("click", () => { protocolosPendAba = b.dataset.pendAba; protocolosPendSubsede = ""; protocolosRenderizarPendencias(); }));
      painel.querySelector("[data-pend-sub]")?.addEventListener("change", e => { protocolosPendSubsede = e.target.value; protocolosRenderizarPendencias(); });
      const campo = painel.querySelector("[data-pend-busca]");
      let t = null;
      campo?.addEventListener("input", e => { clearTimeout(t); t = setTimeout(() => {
        protocolosPendBusca = e.target.value; protocolosRenderizarPendencias();
        const novo = $("ead-protocolos-pendentes")?.querySelector("[data-pend-busca]");
        if (novo) { novo.focus(); novo.setSelectionRange(novo.value.length, novo.value.length); }
      }, 250); });
      painel.querySelectorAll("[data-pend-grupo]").forEach(d => d.addEventListener("toggle", () => {
        if (d.open) protocolosPendAbertos.add(d.dataset.pendGrupo); else protocolosPendAbertos.delete(d.dataset.pendGrupo);
      }));
      painel.querySelectorAll("[data-pend-add]").forEach(b => b.addEventListener("click", () => presencialAbrirModalProtocolo(window.__pendRows[Number(b.dataset.pendAdd)])));
      painel.querySelectorAll("[data-pend-ver]").forEach(b => b.addEventListener("click", () => {
        const row = window.__pendRows[Number(b.dataset.pendVer)];
        presencialUltimaBusca = "";
        presencialRenderizarCursosDoMunicipio(row.municipio, row.uf, row.subsede,
          presencialIdentificadorUnidadeCuritiba(row), presencialIdentificadorAgrupamento(row));
        $("ead-mapa-detalhes")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }));
    }

    // Lista "Minhas unidades presenciais", agrupada por subsede, logo abaixo do mapa.
    function presencialRenderizarPainelUnidades(registrosPresenciais) {
      let painel = $("ead-presencial-unidades");
      const mapa = registrosPresenciais ? eadMapaPrepararElemento() : $("ead-mapa-painel");
      if (!registrosPresenciais) { if (painel) painel.hidden = true; return; }
      if (!painel) {
        if (!mapa) return;
        painel = document.createElement("section");
        painel.id = "ead-presencial-unidades";
        painel.className = "ead-pres-painel";
        mapa.insertAdjacentElement("afterend", painel);
      }
      painel.hidden = false;
      const unidades = presencialUnidadesAgrupadas(registrosPresenciais);
      const porSub = new Map();
      unidades.forEach(u => { const s = u.row.subsede || "Sem subsede"; if (!porSub.has(s)) porSub.set(s, []); porSub.get(s).push(u); });
      const subs = [...porSub.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));
      const totAprov = unidades.reduce((t, u) => t + u.aprovados, 0);
      const semMapa = unidades.filter(u => !u.coord).length;
      const esc = v => escaparHTML(String(v ?? ""));
      painel.innerHTML = `
        <div class="ead-pres-topo">
          <div><h3>Minhas unidades presenciais</h3>
          <p>${unidades.length} unidade(s) em ${subs.length} subsede(s) · ${totAprov.toLocaleString("pt-BR")} curso(s) aprovado(s)${semMapa ? ` · ⚠️ ${semMapa} sem localização no mapa` : ""}. Clique numa unidade para ver no mapa e abrir os cursos.</p></div>
          <div class="ead-pres-legenda"><span><i style="background:#16835b"></i>Ativa com curso aprovado</span><span><i style="background:#d48a1a"></i>Ativa sem aprovado</span><span><i style="background:#c62828"></i>Fechada</span><span class="ead-pres-num">12</span> = cursos aprovados</div>
        </div>
        ${subs.map(s => {
          const us = porSub.get(s).sort((a, b) => b.aprovados - a.aprovados || String(a.row.municipio).localeCompare(String(b.row.municipio), "pt-BR"));
          return `<div class="ead-pres-grupo"><h4>${esc(s)} <small>${us.length} unidade(s) · ${us.reduce((t, u) => t + u.aprovados, 0)} aprovado(s)</small></h4>
            <div class="ead-pres-lista">${us.map(u => {
              const cor = !u.ativa ? "#c62828" : u.aprovados > 0 ? "#16835b" : "#d48a1a";
              const nome = u.row.nome_unidade || u.row.municipio || "Unidade";
              return `<button type="button" class="ead-pres-item" data-pres-chave="${esc(u.key)}" ${u.coord ? "" : "disabled title=\"Sem localização no mapa\""}>
                <span class="ead-pres-num" style="background:${cor}">${u.aprovados}</span>
                <span class="ead-pres-txt"><strong>${esc(nome)}</strong><small>${esc(u.row.municipio || "")}${u.row.uf ? " - " + esc(u.row.uf) : ""} · ${esc(u.row.endereco || "Endereço não informado")}</small>
                <small>${u.aprovados} aprovado(s) de ${u.cursos.size || u.rows.length} curso(s)${u.ativa ? "" : " · UNIDADE FECHADA"}</small></span></button>`;
            }).join("")}</div></div>`;
        }).join("") || `<p class="ead-pres-vazio">Nenhuma unidade presencial com estes filtros.</p>`}`;
      painel.querySelectorAll("[data-pres-chave]").forEach(b => b.addEventListener("click", () => {
        const m = presencialMarcadoresPorChave.get(b.dataset.presChave);
        if (!m || !eadMapa) return;
        eadMapa.setView(m.getLatLng(), Math.max(eadMapa.getZoom(), 11), { animate: true });
        m.openPopup(); m.fire("click");
        $("ead-mapa-canvas")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }));
    }

    function renderizarAnaliseEaD() {
      const modoFonte = $("ead-filtro-fonte")?.value || "ead";
      const registrosEaD = obterRegistrosEaDFiltrados();
      const registrosPresenciais = obterRegistrosPresenciaisFiltrados();

      const setCard = (id, label, value) => {
        const valueEl = $(id);
        if (valueEl) valueEl.textContent = Number(value || 0).toLocaleString("pt-BR");
        const labelEl = valueEl?.previousElementSibling;
        if (labelEl) labelEl.textContent = label;
      };

      const ate70 = registrosEaD.filter(r => {
        const d = numeroSeguro(r.distancia_km);
        return d !== null && d <= 70;
      }).length;
      const acima70 = registrosEaD.filter(r => {
        const d = numeroSeguro(r.distancia_km);
        return d !== null && d > 70;
      }).length;
      const potencialAte99 = registrosEaD.filter(r => {
        const p = numeroSeguro(r.potencial_cota);
        return p !== null && p <= 99;
      }).length;

      const unidades = new Map();
      registrosPresenciais.forEach(row => {
        const key = presencialChaveUnidade(row);
        if (!key) return;
        if (!unidades.has(key)) unidades.set(key, { rows: [], cursos: new Set() });
        const item = unidades.get(key);
        item.rows.push(row);
        if (row.curso) item.cursos.add(normalize(row.curso));
      });

      if (modoFonte === "presencial") {
        const aprovados = presencialRegistrosAprovados(registrosPresenciais);
        const unidadesAprovadas = new Set(aprovados.map(presencialChaveUnidade).filter(Boolean));
        const municipiosAprovados = new Set(
          aprovados.map(row => `${normalize(row.municipio)}|${normalize(row.uf)}`).filter(Boolean)
        );
        const cursosDiferentes = new Set(
          aprovados.map(row => normalize(row.curso)).filter(Boolean)
        );

        setCard("ead-total", "Cursos aprovados", aprovados.length);
        setCard("ead-ate70", "Unidades com cursos aprovados", unidadesAprovadas.size);
        setCard("ead-acima70", "Municípios atendidos", municipiosAprovados.size);
        setCard("ead-potencial99", "Cursos diferentes", cursosDiferentes.size);
      } else if (modoFonte === "todos") {
        setCard("ead-total", "Municípios EaD", registrosEaD.length);
        setCard("ead-ate70", "Unidades presenciais", unidades.size);
        setCard("ead-acima70", "Municípios EaD até 70 km", ate70);
        setCard("ead-potencial99", "Cursos presenciais", new Set(registrosPresenciais.map(r => normalize(r.curso)).filter(Boolean)).size);
      } else {
        setCard("ead-total", "Municípios encontrados", registrosEaD.length);
        setCard("ead-ate70", "Até 70 km", ate70);
        setCard("ead-acima70", "Acima de 70 km", acima70);
        setCard("ead-potencial99", "Potencial até 99", potencialAte99);
      }

      const apenasPresencial = modoFonte === "presencial";
      if ($("ead-filtro-distancia")) $("ead-filtro-distancia").disabled = apenasPresencial;
      if ($("ead-filtro-potencial")) $("ead-filtro-potencial").disabled = apenasPresencial;
      document.querySelectorAll("#ead-section .ead-so-presencial").forEach(e => { e.hidden = modoFonte === "ead"; });
      document.querySelectorAll("#ead-section .ead-so-ead").forEach(e => { e.hidden = apenasPresencial; });
      presencialRenderizarPainelUnidades(modoFonte === "ead" ? null : registrosPresenciais);
      protocolosRenderizarPendencias();

      const tabela = document.querySelector("#ead-section .ead-tabela");
      if (tabela) tabela.hidden = apenasPresencial;
      if (!apenasPresencial) renderizarTabelaEaD(registrosEaD);

      atualizarMapaEaD(registrosEaD, registrosPresenciais);
    }

    // ==================================================
    // EaD — TABELA
    // ==================================================

    function renderizarTabelaEaD(registros) {
      const tbody = $("ead-tabela-corpo");
      if (!tbody) return;

      tbody.replaceChildren();

      const ordenados = [...registros].sort((a, b) =>
        String(a.municipio || "").localeCompare(String(b.municipio || ""), "pt-BR")
      );

      const total = ordenados.length;
      const totalPaginas = Math.max(1, Math.ceil(total / EAD_PAGE_SIZE));

      if (eadPaginaAtual > totalPaginas) eadPaginaAtual = totalPaginas;
      if (eadPaginaAtual < 1) eadPaginaAtual = 1;

      if (!total) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");

        td.colSpan = 11;
        td.textContent = "Nenhum município encontrado para os filtros selecionados.";

        tr.appendChild(td);
        tbody.appendChild(tr);

        atualizarPaginacaoEaD(0, 0, 0, 1);
        return;
      }

      const inicio = (eadPaginaAtual - 1) * EAD_PAGE_SIZE;
      const fim = Math.min(inicio + EAD_PAGE_SIZE, total);

      ordenados.slice(inicio, fim).forEach(r => {
        const tr = document.createElement("tr");

        const distancia = numeroSeguro(r.distancia_km);
        const potencial = numeroSeguro(r.potencial_cota);

        const distanciaFormatada = distancia === null
          ? "—"
          : `${distancia.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })} km${!EAD_RODOVIA_ATIVA ? "" : r.distancia_tipo === "rodovia" ? (r.tempo_rodovia_min != null ? ` · ${eadFormatarTempo(r.tempo_rodovia_min)}` : "") : " (reta)"}`;

        const potencialFormatado = potencial === null
          ? valorTexto(r.potencial_cota)
          : potencial.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

        const atualizado = r.atualizado_em ? formatarDataEaD(r.atualizado_em) : "—";

        [
          r.municipio,
          r.uf,
          potencialFormatado,
          r.ponto_mais_proximo,
          r.uf_ponto,
          r.tipo_ponto,
          r.subsede_responsavel,
          distanciaFormatada,
          r.classificacao_distancia,
          r.classificacao_potencial,
          r.status_calculo
        ].forEach(valor => {
          const td = document.createElement("td");
          td.textContent = valorTexto(valor);
          tr.appendChild(td);
        });

        tr.title = `Última atualização: ${atualizado}`;
        tr.style.cursor = "pointer";

        tr.addEventListener("click", () => {
          const filtroMunicipio = $("ead-filtro-municipio");

          if (filtroMunicipio) {
            filtroMunicipio.value = r.municipio || "";
          }

          // Evita que filtros de outros campos escondam o município selecionado.
          ["ead-filtro-uf", "ead-filtro-distancia", "ead-filtro-potencial"].forEach(id => {
            if ($(id)) $(id).value = "";
          });

          eadPaginaAtual = 1;
          renderizarAnaliseEaD();

          $("ead-mapa-painel")?.scrollIntoView({
            behavior: "smooth",
            block: "start"
          });
        });

        tbody.appendChild(tr);
      });

      atualizarPaginacaoEaD(total, inicio + 1, fim, totalPaginas);
    }

    function formatarDataEaD(value) {
      const data = new Date(value);
      if (Number.isNaN(data.getTime())) return String(value);
      return data.toLocaleString("pt-BR");
    }

    function atualizarPaginacaoEaD(total, primeiro, ultimo, totalPaginas) {
      const info = $("ead-paginacao-info");
      const anterior = $("ead-pagina-anterior");
      const proxima = $("ead-pagina-proxima");

      if (info) {
        info.textContent = total
          ? `Exibindo ${primeiro}–${ultimo} de ${total.toLocaleString("pt-BR")} municípios · Página ${eadPaginaAtual} de ${totalPaginas}`
          : "Nenhum município para exibir.";
      }

      if (anterior) anterior.disabled = eadPaginaAtual <= 1;
      if (proxima) proxima.disabled = eadPaginaAtual >= totalPaginas || total === 0;
    }

    /* BI APRENDIZ, BI ESTÁGIO e CARTEIRA SUBSEDE removidos temporariamente.
       Serão reconstruídos individualmente em etapas futuras. */

    /* CONTROLE DE VAGAS APRENDIZ integrado ao Portal BI GERAR.
       IIFE isola variáveis e IDs do restante do portal. */
    (() => {

    /**
     * GERAR — CONTROLE DE VAGAS APRENDIZ
     * Fonte: public.vw_vagas_aprendiz_bi
     * Requer Chart.js, Supabase JS v2 e config.js.
     *
     * ATUALIZAÇÕES:
     * - Tabela com paginação de 20 registros.
     * - Botões para avançar e voltar entre páginas.
     * - Contador da página e total de registros filtrados.
     * - Valores visíveis diretamente nos três gráficos.
     * - Exportação CSV mantém todos os registros filtrados.
     * - Preserva filtros, indicadores e conexão com Supabase.
     */

    "use strict";

    const VIEW = "vw_vagas_aprendiz_bi";
    const PAGE_SIZE = 1000;
    const REGISTROS_POR_PAGINA = 20;

    let registros = [];
    window.dadosVagas = () => registros;
    let charts = {};
    let carregamentoEmAndamento = false;
    let paginaAtual = 1;
    let paginaCursosAtual = 0;
    let cursosRankingAtual = [];
    const CURSOS_POR_PAGINA = 5;

    const $ = id => document.getElementById(id);

    /* =====================================================
       CLIENTE E FUNÇÕES AUXILIARES
    ===================================================== */

    function obterSupabase() {
      return window.sb || window.supabaseClient || null;
    }

    function normalizar(valor) {
      return String(valor ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .trim();
    }

    function statusRegistro(r) {
      return String(r.status_simplificado || r.status || "Sem status");
    }

    function empresaRegistro(r) {
      return String(r.empresa || r.razao_social || "Não informada");
    }

    function solicitanteRegistro(r) {
      return String(r.solicitado_por || "Não informado");
    }

    function cursoRegistro(r) {
      // A view vw_vagas_aprendiz_bi fornece o nome padronizado em curso_bi.
      // Ele tem prioridade para evitar exibir localidade ou categoria genérica.
      const valor = r.curso_bi || r.nome_curso || r.curso_nome || r.nome_do_curso ||
        r.curso || r.tipo_curso || r.curso_area || "Não informado";
      let nome = String(valor).replace(/\s+/g, " ").trim();

      // Remove a localidade apenas quando ela aparece como sufixo e corresponde
      // a um campo de local conhecido no próprio registro.
      const locais = [r.local_atendimento, r.cidade, r.cidade_uf, r.subsede]
        .filter(Boolean)
        .map(v => String(v).trim().toLocaleUpperCase("pt-BR"));
      for (const separador of [" — ", " | ", " - "]) {
        const partes = nome.split(separador);
        if (partes.length > 1) {
          const sufixo = partes.slice(1).join(separador).trim().toLocaleUpperCase("pt-BR");
          if (locais.includes(sufixo)) {
            nome = partes[0].trim();
            break;
          }
        }
      }
      return nome || "Não informado";
    }

    function dataSolicitacaoRegistro(r) {
      return r.solicitado_em || r.data_solicitacao || null;
    }

    // O período do relatório é agrupado pelo mês/ano da data de solicitação
    // disponível na view. Assim, o usuário escolhe um mês sem precisar
    // preencher manualmente duas datas.
    function periodoRelatorioRegistro(r) {
      const data = dataISO(dataSolicitacaoRegistro(r));
      return data ? data.slice(0, 7) : "";
    }

    function formatarPeriodoRelatorio(periodo) {
      if (!/^\d{4}-\d{2}$/.test(String(periodo || ""))) return String(periodo || "");
      const [ano, mes] = periodo.split("-");
      const nomes = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
      return `${nomes[Number(mes) - 1]} / ${ano}`;
    }

    function preencherFiltroPeriodo() {
      const select = $("vagas-filtroPeriodo");
      if (!select) return;
      const anterior = select.value;
      const periodos = [...new Set(registros.map(periodoRelatorioRegistro).filter(Boolean))]
        .sort((a, b) => b.localeCompare(a));
      select.replaceChildren(new Option("Todos os períodos", ""));
      periodos.forEach(periodo => select.add(new Option(formatarPeriodoRelatorio(periodo), periodo)));
      if (periodos.includes(anterior)) select.value = anterior;
    }

    function formatarData(valor) {
      if (!valor) return "—";

      const texto = String(valor);
      const somenteData = texto.match(/^(\d{4})-(\d{2})-(\d{2})$/);

      if (somenteData) {
        return `${somenteData[3]}/${somenteData[2]}/${somenteData[1]}`;
      }

      const data = new Date(valor);

      if (Number.isNaN(data.getTime())) {
        return texto;
      }

      return data.toLocaleDateString("pt-BR", {
        timeZone: "America/Sao_Paulo"
      });
    }

    function escaparHTML(valor) {
      return String(valor ?? "").replace(/[&<>"']/g, caractere => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[caractere]);
    }

    function mostrarMensagem(texto, tipo = "info") {
      const elemento = $("vagas-mensagem");

      if (!elemento) return;

      elemento.textContent = texto;
      elemento.className = `vagas-message ${tipo}`;
    }

    function dataISO(valor) {
      if (!valor) return "";

      const texto = String(valor);
      const somenteData = texto.match(/^(\d{4}-\d{2}-\d{2})/);

      if (somenteData) {
        return somenteData[1];
      }

      const data = new Date(valor);

      if (Number.isNaN(data.getTime())) {
        return "";
      }

      const partes = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(data);

      const valores = {};

      partes.forEach(parte => {
        valores[parte.type] = parte.value;
      });

      return `${valores.year}-${valores.month}-${valores.day}`;
    }

    function formatarNumero(valor) {
      return Number(valor || 0).toLocaleString("pt-BR");
    }

    /* =====================================================
       CARREGAMENTO PAGINADO DO SUPABASE
    ===================================================== */

    async function carregarDados() {
      const sb = obterSupabase();

      if (!sb || typeof sb.from !== "function") {
        throw new Error(
          "Cliente Supabase não encontrado. Confira se config.js inicializa window.sb ou window.supabaseClient."
        );
      }

      // Busca várias páginas ao mesmo tempo (mais rápido).
      return await lerEmParalelo(({ contar }) => sb.from(VIEW).select("*", contar ? { count: "exact" } : undefined))
        .catch(error => { throw new Error(`Erro ao consultar a view ${VIEW}: ${error.message}`); });
    }

    /* =====================================================
       PREENCHIMENTO DOS FILTROS
    ===================================================== */

    function preencherFiltro(id, valores, textoInicial) {
      const select = $(id);

      if (!select) return;

      const valorAnterior = select.value;

      const unicos = [...new Set(
        valores
          .map(valor => String(valor ?? "").trim())
          .filter(valor =>
            valor &&
            valor !== "Não informado" &&
            valor !== "Não informada" &&
            valor !== "Sem status"
          )
      )].sort((a, b) => a.localeCompare(b, "pt-BR"));

      select.replaceChildren(new Option(textoInicial, ""));

      unicos.forEach(valor => {
        select.add(new Option(valor, valor));
      });

      if (unicos.includes(valorAnterior)) {
        select.value = valorAnterior;
      }
    }

    /* =====================================================
       FILTROS COMBINADOS
    ===================================================== */

    function aplicarFiltros() {
      const busca = normalizar($("vagas-busca")?.value);
      const subsede = $("vagas-filtroSubsede")?.value || "";
      const status = $("vagas-filtroStatus")?.value || "";
      const curso = $("vagas-filtroCurso")?.value || "";
      const empresa = $("vagas-filtroEmpresa")?.value || "";
      const solicitante = $("vagas-filtroSolicitante")?.value || "";
      const periodo = $("vagas-filtroPeriodo")?.value || "";

      return registros.filter(r => {
        const textoBusca = normalizar([
          r.id_vaga,
          r.id_registro,
          r.id,
          r.empresa,
          r.razao_social,
          r.cidade_uf,
          r.cidade,
          r.subsede,
          r.curso_bi,
          r.curso,
          r.tipo_curso,
          r.nome_curso,
          r.curso_nome,
          r.nome_do_curso,
          r.angariador,
          r.solicitado_por,
          r.status,
          r.status_simplificado,
          r.cnpj
        ].join(" "));

        if (busca && !textoBusca.includes(busca)) {
          return false;
        }

        if (subsede && String(r.subsede || "") !== subsede) {
          return false;
        }

        if (status && statusRegistro(r) !== status) {
          return false;
        }

        if (curso && cursoRegistro(r) !== curso) {
          return false;
        }

        if (empresa && empresaRegistro(r) !== empresa) {
          return false;
        }

        if (solicitante && solicitanteRegistro(r) !== solicitante) {
          return false;
        }

        if (periodo && periodoRelatorioRegistro(r) !== periodo) {
          return false;
        }

        return true;
      });
    }

    /* =====================================================
       AGRUPAMENTO DOS GRÁFICOS
    ===================================================== */

    function contarPor(lista, obterValor) {
      const contagem = new Map();

      lista.forEach(registro => {
        const valor = String(
          obterValor(registro) || "Não informada"
        );

        contagem.set(
          valor,
          (contagem.get(valor) || 0) + 1
        );
      });

      return [...contagem.entries()]
        .sort((a, b) => b[1] - a[1]);
    }

    function destruirGraficos() {
      Object.values(charts).forEach(grafico => {
        if (grafico) {
          grafico.destroy();
        }
      });

      charts = {};
    }

    /* =====================================================
       PLUGIN: NÚMEROS VISÍVEIS NOS GRÁFICOS
       Não precisa instalar biblioteca adicional.
    ===================================================== */

    const pluginRotulosValores = {
      id: "rotulosValoresGerar",

      afterDatasetsDraw(chart) {
        const ctx = chart.ctx;
        const tipo = chart.config.type;

        ctx.save();

        chart.data.datasets.forEach((dataset, datasetIndex) => {
          const meta = chart.getDatasetMeta(datasetIndex);

          if (meta.hidden || !meta.data) return;

          meta.data.forEach((elemento, index) => {
            const valor = dataset.data[index];

            if (
              valor === null ||
              valor === undefined ||
              !Number.isFinite(Number(valor))
            ) {
              return;
            }

            const texto = formatarNumero(valor);

            ctx.save();

            ctx.font = "600 11px Arial, sans-serif";
            ctx.textBaseline = "middle";

            if (tipo === "doughnut" || tipo === "pie") {
              // Fatias muito pequenas não recebem rótulo para evitar sobreposição.
              const total = dataset.data.reduce((soma, item) => soma + (Number(item) || 0), 0);
              if (!total || (Number(valor) / total) < 0.045) return;

              /* Posiciona o número no centro de cada fatia. */
              const propriedades = elemento.getProps(
                [
                  "x",
                  "y",
                  "startAngle",
                  "endAngle",
                  "innerRadius",
                  "outerRadius"
                ],
                true
              );

              const angulo =
                (propriedades.startAngle + propriedades.endAngle) / 2;

              const raio =
                (propriedades.innerRadius + propriedades.outerRadius) / 2;

              const x = propriedades.x + Math.cos(angulo) * raio;
              const y = propriedades.y + Math.sin(angulo) * raio;

              ctx.textAlign = "center";
              ctx.fillStyle = "#FFFFFF";
              ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
              ctx.shadowBlur = 2;

              ctx.fillText(texto, x, y);
            } else {
              /*
               * Posiciona os números acima das barras
               * e dos pontos da linha mensal.
               */
              const posicao = elemento.tooltipPosition();

              ctx.fillStyle = "#263238";
              ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
              ctx.shadowBlur = 2;

              if (chart.options.indexAxis === "y") {
                ctx.textAlign = "left";
                ctx.fillText(texto, posicao.x + 8, posicao.y);
              } else {
                ctx.textAlign = "center";
                ctx.fillText(texto, posicao.x, posicao.y - 10);
              }
            }

            ctx.restore();
          });
        });

        ctx.restore();
      }
    };

    /* =====================================================
       CRIAÇÃO DOS GRÁFICOS
    ===================================================== */

    function criarGrafico(id, tipo, labels, valores, titulo, horizontal = false) {
      const canvas = $(id);

      if (!canvas || typeof Chart === "undefined") {
        return;
      }

      if (String(id).startsWith("vagas-")) { charts[id] = criarGraficoVagasBonito(canvas, id, tipo, labels, valores, titulo); return; }

      charts[id] = new Chart(canvas, {
        type: tipo,

        data: {
          labels,

          datasets: [{
            label: titulo,
            data: valores,
            borderWidth: 2,
            borderRadius: tipo === "bar" ? 5 : 0,
            tension: 0.3,
            fill: false,

            /*
             * Mantém os gráficos legíveis.
             * As cores podem seguir o padrão do Chart.js
             * configurado no projeto.
             */
            pointRadius: tipo === "line" ? 3 : 0,
            pointHoverRadius: tipo === "line" ? 4 : 0
          }]
        },

        plugins: [pluginRotulosValores],

        options: {
          responsive: true,
          maintainAspectRatio: false,
          ...(horizontal ? { indexAxis: "y" } : {}),
          onClick: (_event, elementos) => {
            if (!elementos?.length) return;
            const indice = elementos[0].index;
            const rotulo = labels[indice];
            const filtroPorGrafico = {
              "vagas-graficoStatus": ["vagas-filtroStatus", rotulo],
              "vagas-graficoSubsede": ["vagas-filtroSubsede", rotulo]
            };
            const destino = filtroPorGrafico[id];
            if (!destino) return;
            const select = $(destino[0]);
            if (!select) return;
            const opcao = [...select.options].find(o => o.value === rotulo || o.textContent === rotulo);
            if (!opcao) return;
            select.value = opcao.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            $( "vagas-aprendiz-section" )?.scrollIntoView({ behavior: "smooth", block: "start" });
          },

          /*
           * Os números já ficam visíveis.
           * A interação por tooltip continua disponível.
           */
          plugins: {
            // ChartDataLabels é utilizado em outro módulo. Desativado neste painel
            // para não duplicar os valores desenhados por pluginRotulosValores.
            datalabels: { display: false },
            legend: {
              display: tipo === "doughnut",
              position: "bottom"
            },
            tooltip: { enabled: true }
          },

          layout: {
            padding: {
              top: 16,
              right: 8,
              bottom: 4,
              left: 4
            }
          },

          scales: tipo === "doughnut" ? {} : horizontal ? {
            x: {
              beginAtZero: true,
              grace: "15%",
              ticks: { precision: 0 }
            },
            y: {
              ticks: { autoSkip: false }
            }
          } : {
            y: {
              beginAtZero: true,
              ticks: { precision: 0 }
            }
          }
        }
      });
    }

    // Gráficos da aba Vagas Aprendiz no visual novo do portal: sem números na lateral,
    // valor e % em cada barra, cores com significado no status e o total no centro da rosca.
    function criarGraficoVagasBonito(canvas, id, tipo, labels, valores, titulo) {
      const AZUL = "#245b91", AZUL2 = "#7fa6dc", TINTA = "#17365d", CINZA = "#8a97a8";
      const fonte = "Manrope, 'Segoe UI', Arial, sans-serif";
      const total = valores.reduce((t, v) => t + (Number(v) || 0), 0);
      const n = v => Number(v || 0).toLocaleString("pt-BR");
      const pct = v => total > 0 ? `${(v / total * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "";
      const area = canvas.closest(".vagas-chart-area");
      const filtrar = (indice) => {
        const destino = { "vagas-graficoStatus": "vagas-filtroStatus", "vagas-graficoSubsede": "vagas-filtroSubsede" }[id];
        const select = destino && $(destino), rotulo = labels[indice];
        const opcao = select && [...select.options].find(o => o.value === rotulo || o.textContent === rotulo);
        if (!opcao) return;
        select.value = opcao.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        $("vagas-aprendiz-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
      };
      const base = {
        responsive: true, maintainAspectRatio: false, animation: { duration: 350 },
        onClick: (_e, el) => { if (el?.length) filtrar(el[0].index); },
        onHover: (e, el) => { if (e.native?.target && ["vagas-graficoStatus", "vagas-graficoSubsede"].includes(id)) e.native.target.style.cursor = el.length ? "pointer" : "default"; },
      };
      const dica = { backgroundColor: "#102744", padding: 10, cornerRadius: 8, titleFont: { family: fonte, weight: "800" }, bodyFont: { family: fonte } };

      // ---------- Status: rosca com cores por significado, total no centro e legenda ao lado
      if (tipo === "doughnut") {
        const corStatus = (nome, i) => {
          const s = normalizar(nome);
          if (s.includes("FECHAD")) return "#1f9d6b";
          if (s.includes("CANCEL")) return "#d6574f";
          if (s.includes("ABERT") || s.includes("PENDENTE") || s.includes("AGUARD")) return "#e29a2d";
          if (s.includes("ANDAMENTO") || s.includes("TRIAGEM") || s.includes("PROCESSO")) return "#3d7fd1";
          return ["#17365d", "#6b8fc4", "#9b6bd6", "#2bb3a3", "#c9a227", "#b56b3a", "#8f9cab", "#e57aa6"][i % 8];
        };
        const larga = (area?.clientWidth || 600) >= 460;
        if (area) area.style.height = larga ? "380px" : "380px";
        const centro = {
          id: "centroVagas",
          afterDraw(chart) {
            const m = chart.getDatasetMeta(0).data[0]; if (!m) return;
            const { ctx } = chart, r = m.innerRadius;
            ctx.save(); ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillStyle = TINTA; ctx.font = `900 ${Math.max(14, r * .42)}px ${fonte}`; ctx.fillText(n(total), m.x, m.y - r * .12);
            ctx.fillStyle = CINZA; ctx.font = `700 ${Math.max(9, r * .17)}px ${fonte}`; ctx.fillText("vagas", m.x, m.y + r * .3);
            ctx.restore();
          }
        };
        return new Chart(canvas, {
          type: "doughnut",
          data: { labels, datasets: [{ data: valores, backgroundColor: labels.map(corStatus), borderColor: "#fff", borderWidth: 2, hoverOffset: 6 }] },
          plugins: [centro],
          options: { ...base, cutout: "64%", layout: { padding: 8 },
            plugins: {
              datalabels: { display: ctx => total > 0 && ctx.dataset.data[ctx.dataIndex] / total >= .06, color: "#fff", font: { family: fonte, weight: "800", size: 11 }, formatter: v => pct(v) },
              legend: { position: larga ? "right" : "bottom",
                labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 8, padding: 9, color: TINTA, font: { family: fonte, size: 11.5, weight: "600" },
                  generateLabels: chart => chart.data.labels.map((l, i) => ({ text: `${l}  ${n(valores[i])} · ${pct(valores[i])}`, fillStyle: chart.data.datasets[0].backgroundColor[i], strokeStyle: "transparent", hidden: !chart.getDataVisibility(i), index: i, fontColor: TINTA })) } },
              tooltip: { ...dica, callbacks: { label: c => ` ${c.label}: ${n(c.raw)} vagas (${pct(c.raw)})` } } } }
        });
      }

      // ---------- Evolução mensal: linha com área, rótulos, média tracejada e maior/menor mês destacados
      if (tipo === "line") {
        const nomesMes = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
        const rot = labels.map(l => { const [m, a] = String(l).split("/"); return nomesMes[Number(m) - 1] ? `${nomesMes[Number(m) - 1]}/${String(a).slice(2)}` : l; });
        const media = valores.length ? total / valores.length : 0;
        const max = Math.max(...valores), min = Math.min(...valores);
        if (area) area.style.height = "280px";
        const linhaMedia = {
          id: "mediaVagas",
          beforeDatasetsDraw(chart) {
            const { ctx, chartArea: a, scales: { y } } = chart; if (!a || !valores.length) return;
            const yy = y.getPixelForValue(media);
            ctx.save(); ctx.strokeStyle = "#9fb0c6"; ctx.setLineDash([6, 5]); ctx.lineWidth = 1.2;
            ctx.beginPath(); ctx.moveTo(a.left, yy); ctx.lineTo(a.right, yy); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = "#6b7a8f"; ctx.font = `700 11px ${fonte}`; ctx.textAlign = "right"; ctx.textBaseline = "bottom";
            ctx.fillText(`média ${Math.round(media).toLocaleString("pt-BR")}/mês`, a.right, yy - 4);
            ctx.restore();
          }
        };
        const corPonto = v => v === max ? "#1f9d6b" : v === min ? "#d6574f" : AZUL;
        return new Chart(canvas, {
          type: "line",
          data: { labels: rot, datasets: [{ label: titulo, data: valores, borderColor: AZUL, borderWidth: 3, tension: .38, fill: true,
            backgroundColor: ctx => { const a = ctx.chart.chartArea; if (!a) return "rgba(36,91,145,.12)"; const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom); g.addColorStop(0, "rgba(36,91,145,.28)"); g.addColorStop(1, "rgba(36,91,145,.02)"); return g; },
            pointRadius: valores.map(v => v === max || v === min ? 6 : 4), pointHoverRadius: 7, pointBackgroundColor: valores.map(corPonto), pointBorderColor: "#fff", pointBorderWidth: 2 }] },
          plugins: [linhaMedia],
          options: { ...base, layout: { padding: { top: 30, right: 18, left: 12, bottom: 0 } },
            plugins: { legend: { display: false },
              datalabels: { display: "auto", align: "top", anchor: "end", offset: 6, clamp: true,
                color: ctx => corPonto(valores[ctx.dataIndex]) === AZUL ? TINTA : corPonto(valores[ctx.dataIndex]),
                font: ctx => ({ family: fonte, weight: "800", size: valores[ctx.dataIndex] === max || valores[ctx.dataIndex] === min ? 12.5 : 11.5 }),
                formatter: v => n(v) },
              tooltip: { ...dica, callbacks: { label: c => ` ${n(c.raw)} vagas solicitadas`, afterLabel: c => { const ant = valores[c.dataIndex - 1]; return ant ? ` ${c.raw >= ant ? "▲" : "▼"} ${Math.abs(Math.round((c.raw / ant - 1) * 100))}% vs mês anterior` : ""; } } } },
            scales: { y: { display: false, beginAtZero: true, grace: "12%" },
              x: { grid: { display: false }, border: { display: false }, ticks: { color: "#5b6b80", font: { family: fonte, weight: "700", size: 11.5 } } } } }
        });
      }

      // ---------- Barras deitadas (subsede, faixa etária, cursos): maior em cima, valor e % na ponta
      const pares = labels.map((l, i) => [l, Number(valores[i]) || 0]);
      if (id === "vagas-graficoSubsede") pares.sort((a, b) => b[1] - a[1]);
      const L = pares.map(p => p[0]), V = pares.map(p => p[1]);
      const ehIdade = id === "vagas-graficoIdade", ehCurso = id === "vagas-graficoCursosAbertas";
      const totalBase = ehCurso && typeof cursosRankingAtual !== "undefined" ? cursosRankingAtual.reduce((t, x) => t + (Number(x[1]) || 0), 0) : total;
      const pctB = v => totalBase > 0 ? `${(v / totalBase * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "";
      const alturaBarra = ehIdade ? 46 : id === "vagas-graficoSubsede" ? 18 : 24;
      if (area) { area.style.height = `${Math.max(ehIdade ? 150 : 180, L.length * (alturaBarra + (ehIdade ? 22 : 10)) + 24)}px`; area.style.minHeight = "0"; }
      const coresIdade = ["#3d7fd1", "#2bb3a3"];
      const cor = (ctx, i) => {
        const a = ctx.chart.chartArea, c1 = ehIdade ? coresIdade[i] + "99" : i === 0 && !ehIdade ? "#5b8fd6" : AZUL2, c2 = ehIdade ? coresIdade[i] : i === 0 ? TINTA : AZUL;
        if (!a) return c2;
        const g = ctx.chart.ctx.createLinearGradient(a.left, 0, a.right, 0); g.addColorStop(0, c1); g.addColorStop(1, c2); return g;
      };
      const corta = t => String(t).length > 28 ? String(t).slice(0, 27) + "…" : String(t);
      return new Chart(canvas, {
        type: "bar",
        data: { labels: L, datasets: [{ label: titulo, data: V, backgroundColor: ctx => cor(ctx, ctx.dataIndex), borderRadius: 7, borderSkipped: false, barThickness: alturaBarra }] },
        options: { ...base, indexAxis: "y", layout: { padding: { right: 8, top: 4 } },
          plugins: { legend: { display: false },
            datalabels: { display: true, anchor: "end", align: "end", offset: 6, clamp: true, color: TINTA, font: { family: fonte, weight: "800", size: ehIdade ? 13 : 11.5 },
              formatter: v => `${n(v)}  ·  ${pctB(v)}` },
            tooltip: { ...dica, callbacks: { title: it => L[it[0].dataIndex], label: c => ` ${n(c.raw)} vagas (${pctB(c.raw)} do total)` } } },
          scales: { x: { display: false, beginAtZero: true, grace: "28%" },
            y: { grid: { display: false }, border: { display: false },
              ticks: { autoSkip: false, color: TINTA, callback: (v, i) => corta(L[i]), font: ctx => ({ family: fonte, size: ehIdade ? 13 : 11.5, weight: ctx.index === 0 && !ehIdade ? "800" : "700" }) } } } }
      });
    }

    /* =====================================================
       FAIXAS ETÁRIAS
       Aceita colunas agregadas (14–18 / 18–24) ou idade/faixa por registro.
    ===================================================== */

    function chaveNormalizada(valor) {
      return normalizar(valor).replace(/[^A-Z0-9]/g, "");
    }

    function valorFaixaEtaria(valor) {
      if (valor === true) return 1;
      if (valor === false || valor == null || valor === "") return 0;
      const numero = Number(String(valor).replace(",", "."));
      if (Number.isFinite(numero)) return Math.max(0, numero);
      return ["SIM", "S", "TRUE", "YES", "X"].includes(normalizar(valor)) ? 1 : 0;
    }

    function obterContagemIdades(lista) {
      const resultado = { menores: 0, maiores: 0 };
      let encontrouCampoIdade = false;

      lista.forEach(registro => {
        // Nome real confirmado na view: faixa_etaria.
        const valor = registro?.faixa_etaria ??
          registro?.faixaEtaria ??
          registro?.faixa_idade ??
          registro?.idade_faixa ??
          null;

        if (valor === null || valor === undefined || String(valor).trim() === "") {
          return;
        }

        encontrouCampoIdade = true;
        const texto = normalizar(valor).replace(/\s+/g, "");

        if (/14(A|ATE|-)18/.test(texto)) {
          resultado.menores += 1;
          return;
        }

        if (/18(A|ATE|-)24/.test(texto)) {
          resultado.maiores += 1;
          return;
        }

        // Compatibilidade caso a view passe uma idade numérica em vez da faixa.
        const idade = Number(String(valor).replace(",", ".").match(/\d+(?:\.\d+)?/)?.[0]);
        if (Number.isFinite(idade) && idade >= 14 && idade < 18) {
          resultado.menores += 1;
        } else if (Number.isFinite(idade) && idade >= 18 && idade <= 24) {
          resultado.maiores += 1;
        }
      });

      resultado.encontrouDados = encontrouCampoIdade;
      return resultado;
    }

    function ehVagaAberta(r) {
      const status = normalizar(statusRegistro(r));
      const encerrada = status.includes("FECHAD") || status.includes("CANCEL");
      const aberta = status.includes("ABERTA") || status.includes("ABERTO") ||
        status.includes("AGUARDANDO") || status.includes("PENDENTE");
      return aberta && !encerrada;
    }

    /* =====================================================
       RANKING DE CURSOS — 5 POR PÁGINA
    ===================================================== */

    function obterControlesPaginacaoCursos() {
      let controles = $("vagas-cursos-paginacao");
      if (controles) return controles;

      const canvas = $("vagas-graficoCursosAbertas");
      const area = canvas?.closest(".vagas-chart-area") || canvas?.parentElement;
      if (!area) return null;

      controles = document.createElement("div");
      controles.id = "vagas-cursos-paginacao";
      controles.className = "vagas-cursos-paginacao";
      controles.innerHTML = `
        <span class="vagas-cursos-pagina-info" id="vagas-cursos-pagina-info">1 de 1</span>
        <div class="vagas-cursos-pagina-acoes">
          <button type="button" id="vagas-cursos-anterior" aria-label="Ver os cinco cursos anteriores" title="Cursos anteriores">‹</button>
          <button type="button" id="vagas-cursos-proximo" aria-label="Ver os próximos cinco cursos" title="Próximos cursos">›</button>
        </div>
      `;
      area.insertAdjacentElement("afterend", controles);

      $("vagas-cursos-anterior")?.addEventListener("click", () => {
        if (paginaCursosAtual > 0) {
          paginaCursosAtual -= 1;
          renderizarPaginaCursos();
        }
      });
      $("vagas-cursos-proximo")?.addEventListener("click", () => {
        const paginas = Math.max(1, Math.ceil(cursosRankingAtual.length / CURSOS_POR_PAGINA));
        if (paginaCursosAtual < paginas - 1) {
          paginaCursosAtual += 1;
          renderizarPaginaCursos();
        }
      });
      return controles;
    }

    function renderizarPaginaCursos() {
      const canvas = $("vagas-graficoCursosAbertas");
      if (!canvas) return;

      const totalPaginas = Math.max(1, Math.ceil(cursosRankingAtual.length / CURSOS_POR_PAGINA));
      paginaCursosAtual = Math.min(Math.max(0, paginaCursosAtual), totalPaginas - 1);
      const inicio = paginaCursosAtual * CURSOS_POR_PAGINA;
      const pagina = cursosRankingAtual.slice(inicio, inicio + CURSOS_POR_PAGINA);

      if (charts["vagas-graficoCursosAbertas"]) {
        charts["vagas-graficoCursosAbertas"].destroy();
        delete charts["vagas-graficoCursosAbertas"];
      }

      const status = $("vagas-filtroStatus")?.value || "";
      criarGrafico(
        "vagas-graficoCursosAbertas",
        "bar",
        pagina.map(item => item[0]),
        pagina.map(item => item[1]),
        status ? `Vagas por curso · ${status}` : "Vagas solicitadas por curso no período",
        true
      );

      const controles = obterControlesPaginacaoCursos();
      const info = $("vagas-cursos-pagina-info");
      const anterior = $("vagas-cursos-anterior");
      const proximo = $("vagas-cursos-proximo");
      if (info) info.textContent = `${paginaCursosAtual + 1} de ${totalPaginas}`;
      if (anterior) anterior.disabled = paginaCursosAtual === 0;
      if (proximo) proximo.disabled = paginaCursosAtual >= totalPaginas - 1;
      if (controles) controles.hidden = cursosRankingAtual.length <= CURSOS_POR_PAGINA;
    }

    /* =====================================================
       ATUALIZAÇÃO DOS GRÁFICOS
    ===================================================== */

    function atualizarGraficos(lista) {
      destruirGraficos();

      const porStatus = contarPor(
        lista,
        statusRegistro
      ).slice(0, 12);

      criarGrafico(
        "vagas-graficoStatus",
        "doughnut",
        porStatus.map(item => item[0]),
        porStatus.map(item => item[1]),
        "Vagas por status"
      );

      const porSubsede = contarPor(
        lista,
        r => r.subsede || "Não informada"
      ).slice(0, 13).reverse();

      criarGrafico(
        "vagas-graficoSubsede",
        "bar",
        porSubsede.map(item => item[0]),
        porSubsede.map(item => item[1]),
        "Vagas por subsede"
      );

      const meses = new Map();

      lista.forEach(r => {
        const dataOriginal = dataSolicitacaoRegistro(r);
        const data = dataISO(dataOriginal);

        let ano;
        let mes;

        if (data) {
          ano = Number(data.slice(0, 4));
          mes = Number(data.slice(5, 7));
        } else {
          ano = Number(r.ano_solicitacao);
          mes = Number(r.mes_solicitacao);
        }

        if (
          !ano ||
          !mes ||
          mes < 1 ||
          mes > 12
        ) {
          return;
        }

        const chave = `${ano}-${String(mes).padStart(2, "0")}`;

        meses.set(
          chave,
          (meses.get(chave) || 0) + 1
        );
      });

      const mesesOrdenados = [...meses.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]));

      criarGrafico(
        "vagas-graficoMensal",
        "line",

        mesesOrdenados.map(([chave]) => {
          const [ano, mes] = chave.split("-");
          return `${mes}/${ano}`;
        }),

        mesesOrdenados.map(([, total]) => total),

        "Vagas solicitadas por mês"
      );

      const idades = obterContagemIdades(lista);
      const avisoIdade = $("vagas-idade-aviso");
      if (avisoIdade) {
        avisoIdade.textContent = idades.encontrouDados
          ? "Faixas calculadas pelo campo faixa_etaria da view vw_vagas_aprendiz_bi."
          : "A view não retornou valores no campo faixa_etaria. Confira os registros e as permissões no Supabase.";
      }
      criarGrafico(
        "vagas-graficoIdade",
        "bar",
        ["Menores · 14 a 18 anos", "Maiores · 18 a 24 anos"],
        [idades.menores, idades.maiores],
        "Vagas por faixa etária"
      );

      // "lista" já respeita período, subsede, curso, empresa, solicitante e status.
      // Conta todas as vagas solicitadas no período, inclusive as já fechadas.
      cursosRankingAtual = contarPor(lista, cursoRegistro)
        .filter(([nome, quantidade]) => nome && nome !== "Não informado" && Number(quantidade) > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"));

      // Exibe cinco cursos por vez; as setas navegam pelo restante do ranking.
      paginaCursosAtual = 0;
      const areaCursos = $("vagas-graficoCursosAbertas")?.closest(".vagas-chart-area");
      if (areaCursos) areaCursos.style.height = "230px";
      renderizarPaginaCursos();
    }

    /* =====================================================
       INDICADORES
    ===================================================== */

    function atualizarIndicadores(lista) {
      const abertas = lista.filter(ehVagaAberta);

      const andamento = lista.filter(r => {
        const s = normalizar(statusRegistro(r));

        return (
          s.includes("ANDAMENTO") ||
          s.includes("PROCESS") ||
          s.includes("SELECAO") ||
          s.includes("SELETIVO")
        ) &&
        !s.includes("FECHAD") &&
        !s.includes("CANCEL");
      });

      if ($("vagas-totalVagas")) {
        $("vagas-totalVagas").textContent =
          formatarNumero(lista.length);
      }

      if ($("vagas-vagasAbertas")) {
        $("vagas-vagasAbertas").textContent =
          formatarNumero(abertas.length);
      }

      if ($("vagas-vagasAndamento")) {
        $("vagas-vagasAndamento").textContent =
          formatarNumero(andamento.length);
      }

      if ($("vagas-totalUnidades")) {
        $("vagas-totalUnidades").textContent =
          formatarNumero(
            new Set(
              lista
                .map(r => String(r.subsede || "").trim())
                .filter(Boolean)
            ).size
          );
      }
    }

    /* =====================================================
       PAGINAÇÃO DA TABELA
    ===================================================== */

    function obterControlesPaginacao() {
      let controles = $("vagas-paginacaoTabela");

      if (controles) return controles;

      const corpo = $("vagas-corpoTabela");
      const tabela = corpo?.closest("table");
      const areaTabela = tabela?.closest(".vagas-table-scroll");

      if (!areaTabela) return null;

      controles = document.createElement("div");
      controles.id = "vagas-paginacaoTabela";

      controles.style.display = "flex";
      controles.style.alignItems = "center";
      controles.style.justifyContent = "space-between";
      controles.style.flexWrap = "wrap";
      controles.style.gap = "10px";
      controles.style.padding = "12px 0 2px";
      controles.style.marginTop = "8px";

      const informacao = document.createElement("span");
      informacao.id = "vagas-informacaoPaginacao";

      informacao.style.fontSize = "13px";
      informacao.style.color = "#64748b";

      const botoes = document.createElement("div");

      botoes.style.display = "flex";
      botoes.style.alignItems = "center";
      botoes.style.gap = "8px";

      const anterior = document.createElement("button");
      anterior.id = "vagas-paginaAnterior";
      anterior.type = "button";
      anterior.textContent = "← Anterior";

      const proximo = document.createElement("button");
      proximo.id = "vagas-paginaProxima";
      proximo.type = "button";
      proximo.textContent = "Próxima →";

      [anterior, proximo].forEach(botao => {
        botao.style.padding = "8px 12px";
        botao.style.border = "1px solid #d1d5db";
        botao.style.borderRadius = "6px";
        botao.style.background = "#ffffff";
        botao.style.color = "#263238";
        botao.style.fontSize = "13px";
        botao.style.cursor = "pointer";
      });

      anterior.addEventListener("click", () => {
        if (paginaAtual > 1) {
          paginaAtual--;
          atualizarTabela(aplicarFiltros());
        }
      });

      proximo.addEventListener("click", () => {
        const lista = aplicarFiltros();
        const totalPaginas = Math.max(
          1,
          Math.ceil(lista.length / REGISTROS_POR_PAGINA)
        );

        if (paginaAtual < totalPaginas) {
          paginaAtual++;
          atualizarTabela(lista);
        }
      });

      botoes.append(anterior, proximo);
      controles.append(informacao, botoes);

      areaTabela.insertAdjacentElement("afterend", controles);

      return controles;
    }

    /* =====================================================
       RENDERIZAÇÃO DA TABELA
    ===================================================== */

    function atualizarTabela(lista) {
      const corpo = $("vagas-corpoTabela");

      if (!corpo) return;

      const total = lista.length;
      const totalPaginas = Math.max(
        1,
        Math.ceil(total / REGISTROS_POR_PAGINA)
      );

      /*
       * Garante que a página atual exista após a aplicação
       * dos filtros ou a atualização dos dados.
       */
      paginaAtual = Math.min(
        Math.max(1, paginaAtual),
        totalPaginas
      );

      const inicio = (paginaAtual - 1) * REGISTROS_POR_PAGINA;
      const fim = Math.min(inicio + REGISTROS_POR_PAGINA, total);

      const pagina = lista.slice(inicio, fim);

      if (!pagina.length) {
        corpo.replaceChildren();

        const linha = document.createElement("tr");
        const celula = document.createElement("td");

        celula.colSpan = 7;
        celula.textContent = "Nenhuma vaga encontrada.";
        celula.style.textAlign = "center";
        celula.style.padding = "20px";

        linha.appendChild(celula);
        corpo.appendChild(linha);
      } else {
        corpo.innerHTML = pagina.map(r => `
          <tr>
            <td>${escaparHTML(r.id_vaga ?? r.id_registro ?? r.id ?? "—")}</td>
            <td>${escaparHTML(empresaRegistro(r))}</td>
            <td>${escaparHTML(r.subsede || "—")}</td>
            <td>${escaparHTML(cursoRegistro(r))}</td>
            <td>${escaparHTML(statusRegistro(r))}</td>
            <td>${escaparHTML(formatarData(dataSolicitacaoRegistro(r)))}</td>
            <td>${escaparHTML(r.periodo || "—")}</td>
          </tr>
        `).join("");
      }

      /*
       * Contador do cabeçalho da tabela.
       */
      if ($("vagas-contadorTabela")) {
        if (total === 0) {
          $("vagas-contadorTabela").textContent = "0 registros";
        } else {
          $("vagas-contadorTabela").textContent =
            `Exibindo ${formatarNumero(inicio + 1)}–${formatarNumero(fim)} de ${formatarNumero(total)} registros`;
        }
      }

      /*
       * Controles de navegação criados automaticamente.
       */
      const controles = obterControlesPaginacao();

      if (controles) {
        const informacao = $("vagas-informacaoPaginacao");
        const anterior = $("vagas-paginaAnterior");
        const proximo = $("vagas-paginaProxima");

        if (informacao) {
          informacao.textContent =
            total === 0
              ? "Nenhum registro"
              : `Página ${formatarNumero(paginaAtual)} de ${formatarNumero(totalPaginas)}`;
        }

        if (anterior) {
          anterior.disabled = paginaAtual <= 1 || total === 0;
          anterior.style.opacity = anterior.disabled ? "0.45" : "1";
          anterior.style.cursor = anterior.disabled ? "not-allowed" : "pointer";
        }

        if (proximo) {
          proximo.disabled = paginaAtual >= totalPaginas || total === 0;
          proximo.style.opacity = proximo.disabled ? "0.45" : "1";
          proximo.style.cursor = proximo.disabled ? "not-allowed" : "pointer";
        }

        controles.style.display =
          total > REGISTROS_POR_PAGINA ? "flex" : "none";
      }
    }

    /* =====================================================
       ATUALIZAÇÃO GERAL
    ===================================================== */

    function atualizarPainel() {
      /*
       * Ao alterar filtros, volta para a primeira página
       * para evitar mostrar uma página vazia por engano.
       */
      paginaAtual = 1;

      const lista = aplicarFiltros();

      atualizarIndicadores(lista);
      atualizarGraficos(lista);
      atualizarTabela(lista);

      mostrarMensagem(
        `${formatarNumero(registros.length)} registros carregados; ` +
        `${formatarNumero(lista.length)} após os filtros.`,
        "success"
      );
    }

    /* =====================================================
       EXPORTAÇÃO CSV
       Exporta TODOS os registros filtrados, não apenas
       os 20 que aparecem na página atual.
    ===================================================== */

    function exportarCSV() {
      const lista = aplicarFiltros();
      const colunas = [
        ["ID da vaga", r => r.id_vaga ?? r.id_registro ?? r.id],
        ["Empresa", empresaRegistro],
        ["CNPJ", r => r.cnpj],
        ["Subsede", r => r.subsede],
        ["Cidade/UF", r => r.cidade_uf || r.cidade],
        ["Curso", cursoRegistro],
        ["Status", statusRegistro],
        ["Solicitado por", solicitanteRegistro],
        ["Angariador", r => r.angariador],
        ["Data da solicitação", dataSolicitacaoRegistro],
        ["Período", r => r.periodo],
        ["Carga horária", r => r.carga_horaria]
      ];
      baixarExcel(`vagas-aprendiz-${dataArquivo()}.xlsx`, [{
        nome: "Vagas",
        titulo: `Controle de Vagas Aprendiz — ${lista.length.toLocaleString("pt-BR")} vaga(s) · exportado em ${new Date().toLocaleString("pt-BR")}`,
        colunas: colunas.map(([titulo]) => ({ titulo, tipo: titulo === "Data da solicitação" ? "data" : "texto" })),
        linhas: lista.map(r => colunas.map(([, obter]) => obter(r)))
      }]);
    }

    /* =====================================================
       EVENTOS DOS FILTROS E BOTÕES
    ===================================================== */

    function configurarEventos() {
      [
        ["vagas-busca", "input"],
        ["vagas-filtroSubsede", "change"],
        ["vagas-filtroStatus", "change"],
        ["vagas-filtroCurso", "change"],
        ["vagas-filtroEmpresa", "change"],
        ["vagas-filtroSolicitante", "change"],
        ["vagas-filtroPeriodo", "change"]
      ].forEach(([id, evento]) => {
        const elemento = $(id);

        if (elemento) {
          elemento.addEventListener(evento, atualizarPainel);
        }
      });

      [
        "vagas-btnAtualizar",
        "vagas-atualizarBtn",
        "vagas-btnRecarregar",
        "vagas-atualizar-topo"
      ].forEach(id => {
        const botao = $(id);

        if (botao) {
          botao.addEventListener("click", iniciarCarregamento);
        }
      });

      [
        "vagas-btnExportarCSV",
        "vagas-exportarCSV",
        "vagas-btnExportar"
      ].forEach(id => {
        const botao = $(id);

        if (botao) {
          botao.addEventListener("click", exportarCSV);
        }
      });

      const botaoLimpar = $("vagas-btnLimpar");

      if (botaoLimpar) {
        botaoLimpar.addEventListener("click", () => {
          [
            "vagas-busca",
            "vagas-filtroSubsede",
            "vagas-filtroStatus",
            "vagas-filtroCurso",
            "vagas-filtroEmpresa",
            "vagas-filtroSolicitante",
            "vagas-filtroPeriodo"
          ].forEach(id => {
            const elemento = $(id);

            if (elemento) {
              elemento.value = "";
            }
          });

          memoriaFiltrosVagas?.limpar();
          atualizarPainel();
        });
      }
    }

    /* =====================================================
       CARREGAMENTO INICIAL E ATUALIZAÇÃO
    ===================================================== */

    const FILTROS_VAGAS = ["vagas-filtroSubsede", "vagas-filtroStatus", "vagas-filtroCurso", "vagas-filtroEmpresa", "vagas-filtroSolicitante", "vagas-filtroPeriodo"];
    let memoriaFiltrosVagas = null;

    async function iniciarCarregamento() {
      if (carregamentoEmAndamento) return;

      carregamentoEmAndamento = true;

      const botaoAtualizar = $("vagas-btnAtualizar") || $("vagas-atualizar-topo");

      if (botaoAtualizar) {
        botaoAtualizar.disabled = true;
        botaoAtualizar.dataset.textoOriginal =
          botaoAtualizar.textContent;
        botaoAtualizar.textContent = "Atualizando...";
      }

      mostrarMensagem("Carregando informações...", "info");

      try {
        const novosRegistros = await carregarDados();

        // Nomes de subsede padronizados (o original fica em subsede_original).
        registros = novosRegistros.map(r => ({
          ...r,
          subsede_original: r.subsede,
          subsede: typeof window.subsedePadrao === "function" ? window.subsedePadrao(r.subsede) : r.subsede
        }));
        paginaAtual = 1;

        preencherFiltro(
          "vagas-filtroSubsede",
          registros.map(r => r.subsede),
          "Todas as subsedes"
        );

        preencherFiltro(
          "vagas-filtroStatus",
          registros.map(statusRegistro),
          "Todos os status"
        );

        preencherFiltro(
          "vagas-filtroCurso",
          registros.map(cursoRegistro),
          "Todos os cursos"
        );

        preencherFiltro(
          "vagas-filtroEmpresa",
          registros.map(empresaRegistro),
          "Todas as empresas"
        );

        preencherFiltro(
          "vagas-filtroSolicitante",
          registros.map(solicitanteRegistro),
          "Todos os solicitantes"
        );

        preencherFiltroPeriodo();

        // Volta com os filtros que o usuário deixou da última vez.
        if (!memoriaFiltrosVagas) memoriaFiltrosVagas = lembrarFiltros("vagas", FILTROS_VAGAS);
        memoriaFiltrosVagas.restaurar();

        atualizarPainel();

        const abertas = registros.filter(ehVagaAberta);
        const limite = Date.now() - 30 * 864e5;
        const antigas = abertas.filter(r => {
          const d = dataISO(dataSolicitacaoRegistro(r));
          return d && new Date(d + "T12:00:00").getTime() < limite;
        });
        window.atualizarResumoInicio?.("vagas", {
          cards: [{
            titulo: "Vagas em aberto", valor: abertas.length,
            detalhe: `${formatarNumero(antigas.length)} abertas há mais de 30 dias`,
            alvo: "#vagas-aprendiz-section", tom: antigas.length ? "atencao" : "ok"
          }],
          alertas: antigas.length ? [{
            nivel: "medio", alvo: "#vagas-aprendiz-section",
            texto: `${formatarNumero(antigas.length)} vaga(s) aberta(s) há mais de 30 dias sem preencher`
          }] : []
        });

        if (registros.length === 0) {
          mostrarMensagem(
            "A consulta terminou, mas a view não retornou registros. Verifique a view e as permissões do Supabase.",
            "error"
          );
        }
      } catch (error) {
        console.error(
          "Erro ao carregar o Controle de Vagas Aprendiz:",
          error
        );

        registros = [];
        paginaAtual = 1;

        atualizarIndicadores([]);
        atualizarGraficos([]);
        atualizarTabela([]);

        mostrarMensagem(
          "Não foi possível carregar os dados: " +
          (error.message || "erro desconhecido."),
          "error"
        );
      } finally {
        carregamentoEmAndamento = false;

        if (botaoAtualizar) {
          botaoAtualizar.disabled = false;
          botaoAtualizar.textContent =
            botaoAtualizar.dataset.textoOriginal || "Atualizar dados";
        }
      }
    }

    /* =====================================================
       INICIALIZAÇÃO
    ===================================================== */

    // Chamado pelo portal depois do login e da checagem de permissão.
    // Antes, o painel tentava carregar ao abrir a página, sem sessão,
    // e o primeiro acesso mostrava erro até clicar em "Atualizar".
    let painelInicializado = false;
    window.inicializarVagasAprendiz = function () {
      if (painelInicializado) return;
      painelInicializado = true;
      configurarEventos();
      iniciarCarregamento();
    };
    })();



    // ==================================================
    // METAS DO APRENDIZ — tabela bi_aprendiz_historico
    // Usa a conexão sb e as permissões existentes do portal.
    // ==================================================
    let metasAprendizRegistros = [];
    let metasGraficos = {};
    let metasAprendizInicializado = false;
    let metasAprendizCargaId = 0;
    let memoriaFiltrosMetas = null, metasFiltrosRestaurados = false;
    const METAS_APRENDIZ_TABELA = "bi_aprendiz_historico";

    function dashboardEhMetasAprendiz(d) {
      const nome = normalize(d?.name || "");
      const id = normalize(d?.id || "");
      return nome.includes("metas do aprendiz") || nome.includes("metas aprendiz") || id === "metas_aprendiz" || id === "metas-aprendiz" || id === "bi_aprendiz_metas";
    }

    function configurarAcessoMetasAprendiz() {
      const section = $("metas-aprendiz-section");
      const nav = $("metas-aprendiz-nav-link");
      if (!section || !nav) return;
      const allowed = currentProfile?.role === "admin" ||
        (["supervisor", "consultor"].includes(currentProfile?.role) ? moduloPermitido("metas_aprendiz") : Boolean(currentUser));
      section.hidden = !allowed; nav.hidden = !allowed;
      if (allowed && !metasAprendizInicializado) {
        metasAprendizInicializado = true;
        memoriaFiltrosMetas = lembrarFiltros("metas-aprendiz", ["metas-tipo", "metas-estado", "metas-subsede"]);
        memoriaFiltrosMetas.restaurar(); // o tipo (Matriz/Polos) já tem opções fixas
        $("metas-tipo")?.addEventListener("change", carregarMetasAprendiz);
        $("metas-mes")?.addEventListener("change", renderizarMetasAprendiz);
        $("metas-subsede")?.addEventListener("change", () => { metasAtualizarFiltroUnidade(); renderizarMetasAprendiz(); });
        $("metas-estado")?.addEventListener("change", () => { metasPreencherSubsedes(); metasAtualizarFiltroUnidade(); renderizarMetasAprendiz(); });
        $("metas-unidade")?.addEventListener("change", renderizarMetasAprendiz);
        $("metas-aprendiz-atualizar")?.addEventListener("click", carregarMetasAprendiz);
        $("metas-aprendiz-exportar")?.addEventListener("click", () => {
          const mes = $("metas-mes")?.selectedOptions?.[0]?.textContent?.trim() || "";
          const tipo = $("metas-tipo")?.value || "";
          exportarTabelasHtml(`metas-aprendiz-${$("metas-mes")?.value || dataArquivo()}.xlsx`, [
            { nome: "Ranking atingimento", titulo: `Metas do Aprendiz — ${$("metas-ranking-titulo")?.textContent?.trim() || "ranking"} · ${tipo} · ${mes}`, tabela: $("metas-ranking-faturamento")?.closest("table") },
            { nome: "Ranking ticket médio", titulo: `Metas do Aprendiz — ticket médio · ${tipo} · ${mes}`, tabela: $("metas-ranking-ticket")?.closest("table") },
            { nome: "Ticket médio mês a mês", titulo: `Metas do Aprendiz — ticket médio mês a mês (faturamento ÷ jovens) · ${tipo}`, tabela: $("metas-ticket-mensal-corpo")?.closest("table") }
          ]);
        });
        $("metas-ranking-modo")?.addEventListener("change", renderizarMetasAprendiz);
        document.querySelectorAll("[data-modo-ranking]").forEach(botao => {
          botao.addEventListener("click", () => {
            const modo = botao.dataset.modoRanking || "faturamento";
            const campo = $("metas-ranking-modo");
            if (campo) campo.value = modo;
            document.querySelectorAll("[data-modo-ranking]").forEach(outro => {
              const ativo = outro === botao;
              outro.classList.toggle("ativo", ativo);
              outro.setAttribute("aria-pressed", String(ativo));
            });
            renderizarMetasAprendiz();
          });
        });
        carregarMetasAprendiz();
      }
    }

    function metasMoeda(v) { return new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL",maximumFractionDigits:2}).format(Number(v)||0); }
    function metasNumero(v) { return new Intl.NumberFormat("pt-BR", {maximumFractionDigits:1}).format(Number(v)||0); }
    function metasPercentual(real, meta) { return meta > 0 ? (real/meta)*100 : 0; }
    function metasEscapar(v) { return String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
    function metasMostrarMensagem(msg, erro=false) { const el=$("metas-aprendiz-message"); if(el){el.textContent=msg;el.style.color=erro?"#b42318":"";} }

    async function carregarMetasAprendiz() {
      sb = window.sb || sb;
      const cargaId = ++metasAprendizCargaId;
      if (!sb) { metasMostrarMensagem("Conexão com Supabase não encontrada (window.sb).", true); return; }
      metasMostrarMensagem("Carregando dados das metas...");
      const btn=$("metas-aprendiz-atualizar"); if(btn) btn.disabled=true;
      try {
        let todos=[]; let inicio=0; const tamanho=1000;
        while(true) {
          const {data,error}=await sb.from(METAS_APRENDIZ_TABELA).select("data_referencia,tipo,subsede,local_atendimento,faturado,numero_jovens,ticket_medio,qt_empresas,meta_numero_jovens,meta_faturamento").eq("tipo",$("metas-tipo")?.value || "Matriz").order("data_referencia",{ascending:true}).range(inicio,inicio+tamanho-1);
          if(error) throw error; todos=todos.concat(data||[]); if(!data || data.length<tamanho) break; inicio+=tamanho;
        }
        if (cargaId !== metasAprendizCargaId) return; // ignora resposta antiga que terminou depois da mais recente
        // Padroniza a subsede (ex.: "Grande Floripa" e "Florianópolis" viram
        // "Grande Florianópolis"; "Guarapuva" vira "Guarapuava").
        todos = todos.map(r => ({ ...r, subsede_original: r.subsede, subsede: subsedePadrao(r.subsede) }));
        metasAprendizRegistros=todos;
        const meses=[...new Set(todos.map(r=>String(r.data_referencia).slice(0,10)))].sort();
        const sel=$("metas-mes"); if(sel){const anterior=sel.value;sel.replaceChildren();meses.slice().reverse().forEach(m=>{const o=document.createElement("option");o.value=m;o.textContent=new Date(m+"T12:00:00").toLocaleDateString("pt-BR",{month:"long",year:"numeric"});sel.appendChild(o);});if(meses.includes(anterior))sel.value=anterior;else if(meses.length)sel.value=meses[meses.length-1];}
        metasPreencherSubsedes();
        if (!metasFiltrosRestaurados) { metasFiltrosRestaurados = true; memoriaFiltrosMetas?.restaurar(); }
        metasAtualizarFiltroUnidade();
        renderizarMetasAprendiz();
        if (todos.length === 0) {
          metasMostrarMensagem(
            "Nenhum registro foi retornado pelo Supabase. Verifique se há dados em public.bi_aprendiz_historico e se existe uma política SELECT (RLS) permitindo a leitura para este usuário autenticado. Se os dados existem no Table Editor, a causa mais provável é a política de leitura.",
            true
          );
        } else {
          metasMostrarMensagem(`${todos.length} registros carregados para ${$("metas-tipo")?.value || "Matriz"}.`);
        }
      } catch(e) {
        if (cargaId !== metasAprendizCargaId) return;
        console.error("Metas do Aprendiz:",e);
        metasMostrarMensagem("Falha ao consultar bi_aprendiz_historico: "+(e.message||"erro desconhecido")+". Confira a conexão, a política SELECT (RLS) e as permissões do usuário.",true);
      }
      finally {if(btn)btn.disabled=false;}
    }

    // Estado (PR, SC, EAD) e a lista de subsedes desse estado; "Todas" = total consolidado.
    function metasPreencherSubsedes() {
      const est = $("metas-estado")?.value || "";
      const subsedes = [...new Set(metasAprendizRegistros.map(r => r.subsede).filter(Boolean))]
        .filter(s => !est || estadoDaSubsede(s) === est).sort((a, b) => a.localeCompare(b, "pt-BR"));
      const sub = $("metas-subsede");
      if (!sub) return;
      const old = sub.value;
      sub.replaceChildren(new Option(est ? `Total ${NOME_ESTADO_SUBSEDE[est]}` : "Todas as subsedes (total)", ""));
      subsedes.forEach(s => sub.add(new Option(s, s)));
      sub.value = subsedes.includes(old) ? old : "";
    }
    const metasNoFiltro = (r, subsede, tipo) => {
      const est = $("metas-estado")?.value || "";
      return (!est || estadoDaSubsede(r?.subsede) === est) && metasRegistroNaSubsede(r, subsede, tipo);
    };

    function metasAtualizarFiltroUnidade() {
      const tipo = $("metas-tipo")?.value || "Matriz";
      const wrap = $("metas-unidade-wrap"), sel = $("metas-unidade");
      if (!wrap || !sel) return;
      const ehPolo = tipo === "Polos";
      wrap.hidden = !ehPolo;
      if (!ehPolo) { sel.replaceChildren(new Option("Todas as unidades da subsede", "")); return; }
      const subsede = $("metas-subsede")?.value || "";
      const unidades = [...new Set(metasAprendizRegistros.filter(r => metasNoFiltro(r, subsede, tipo)).map(r => r.local_atendimento).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
      const anterior = sel.value;
      sel.replaceChildren(new Option("Todas as unidades da subsede", ""));
      unidades.forEach(u => sel.add(new Option(u, u)));
      sel.value = unidades.includes(anterior) ? anterior : "";
    }

    // No painel Matriz, o registro "Polos Curitiba" compõe o consolidado de Curitiba.
    // Ao filtrar Curitiba, considera os dois registros; no total geral, cada registro
    // entra uma única vez. No ranking da Matriz, os dois ficam agrupados em Curitiba.
    function metasRegistroNaSubsede(r, subsede, tipo) {
      if (!subsede) return true;

      const subsedeRegistro = normalize(r?.subsede || "");
      const subsedeFiltro = normalize(subsede);

      if (tipo === "Matriz" && subsedeFiltro === "curitiba") {
        return subsedeRegistro === "curitiba" || subsedeRegistro === "polos curitiba";
      }

      return r?.subsede === subsede;
    }

    function aplicarCorBarraMeta(elemento, percentual) {
      if (!elemento) return;

      const p = Number(percentual) || 0;
      const cor = p > 100
        ? "#16835b"  // Verde: meta superada
        : p >= 90
          ? "#eab308" // Amarelo: de 90% até 100%
          : "#dc4242"; // Vermelho: abaixo de 90%

      elemento.style.width = Math.max(0, Math.min(100, p)) + "%";
      // "background" (e não só backgroundColor) para substituir o degradê verde
      // do CSS; antes a barra ficava sempre verde, mesmo abaixo da meta.
      elemento.style.background = cor;
      elemento.style.transition = "width .35s ease, background-color .25s ease";
    }

    function renderizarMetasAprendiz() {
      const mes = $("metas-mes")?.value || "";
      const subsede = $("metas-subsede")?.value || "";
      const unidade = $("metas-unidade")?.value || "";
      const tipo = $("metas-tipo")?.value || "Matriz";

      const registrosDoMes = metasAprendizRegistros.filter(r =>
        String(r.data_referencia).slice(0, 10) === mes &&
        metasNoFiltro(r, subsede, tipo) &&
        (!unidade || r.local_atendimento === unidade)
      );

      const agregado = registrosDoMes.reduce((a, r) => {
        a.faturado += Number(r.faturado) || 0;
        a.jovens += Number(r.numero_jovens) || 0;
        a.empresas += Number(r.qt_empresas) || 0;
        a.metaF += Number(r.meta_faturamento) || 0;
        a.metaJ += Number(r.meta_numero_jovens) || 0;
        a.ticketNumerador += Number(r.ticket_medio) || 0;
        a.n++;
        return a;
      }, { faturado: 0, jovens: 0, empresas: 0, metaF: 0, metaJ: 0, ticketNumerador: 0, n: 0 });

      const ticket = agregado.n ? agregado.ticketNumerador / agregado.n : 0;
      const set = (id, v) => {
        const e = $(id);
        if (e) e.textContent = v;
      };

      set("metas-faturado", metasMoeda(agregado.faturado));
      set("metas-faturamento-meta", "Meta: " + metasMoeda(agregado.metaF));
      set("metas-jovens", metasNumero(agregado.jovens));
      set("metas-jovens-meta", "Meta: " + metasNumero(agregado.metaJ));
      set("metas-empresas", metasNumero(agregado.empresas));
      set("metas-ticket", metasMoeda(ticket));

      const pF = metasPercentual(agregado.faturado, agregado.metaF);
      const pJ = metasPercentual(agregado.jovens, agregado.metaJ);
      set("metas-faturamento-percentual", pF.toFixed(1) + "% da meta" + (agregado.metaF > 0 ? " · faltam " + metasMoeda(Math.max(0, agregado.metaF - agregado.faturado)) : ""));
      set("metas-jovens-percentual", pJ.toFixed(1) + "% da meta" + (agregado.metaJ > 0 ? " · faltam " + metasNumero(Math.max(0, agregado.metaJ - agregado.jovens)) : ""));

      aplicarCorBarraMeta($("metas-faturamento-barra"), pF);
      aplicarCorBarraMeta($("metas-jovens-barra"), pJ);

      // Os gráficos usam a mesma regra do cartão: Curitiba Matriz inclui Polos Curitiba.
      const meses = [...new Set(metasAprendizRegistros.map(r => String(r.data_referencia).slice(0, 10)))].sort();
      const historico = meses.map(m => {
        const rows = metasAprendizRegistros.filter(r =>
          String(r.data_referencia).slice(0, 10) === m &&
          metasNoFiltro(r, subsede, tipo) &&
          (!unidade || r.local_atendimento === unidade)
        );
        return {
          m,
          f: rows.reduce((s, r) => s + (Number(r.faturado) || 0), 0),
          mf: rows.reduce((s, r) => s + (Number(r.meta_faturamento) || 0), 0),
          j: rows.reduce((s, r) => s + (Number(r.numero_jovens) || 0), 0),
          mj: rows.reduce((s, r) => s + (Number(r.meta_numero_jovens) || 0), 0)
        };
      });

      desenharRealizadoMeta("metas-grafico-faturamento", historico.map(x => x.m), historico.map(x => x.f), historico.map(x => x.mf), true, "Faturado");
      desenharRealizadoMeta("metas-grafico-jovens", historico.map(x => x.m), historico.map(x => x.j), historico.map(x => x.mj), false, "Jovens");

      const dimensaoRanking = tipo === "Polos" ? "Unidade / Polo" : "Subsede";
      const thRanking = $("metas-ranking-dimensao");
      if (thRanking) thRanking.textContent = dimensaoRanking;
      const thTicket = $("metas-ranking-ticket-dimensao");
      if (thTicket) thTicket.textContent = dimensaoRanking;

      // O botão alterna o mesmo ranking entre faturamento e atingimento de jovens.
      const modoRanking = $("metas-ranking-modo")?.value || "faturamento";
      const tituloRanking = $("metas-ranking-titulo");
      const tabelaRanking = $("metas-ranking-faturamento");
      const cabecalhoRanking = $("metas-ranking-cabecalho");
      if (tituloRanking) {
        tituloRanking.textContent = modoRanking === "aprendiz"
          ? "Ranking de subsedes — atingimento de aprendizes"
          : "Ranking de subsedes — atingimento de faturamento";
      }
      if (cabecalhoRanking) {
        cabecalhoRanking.innerHTML = modoRanking === "aprendiz"
          ? `<th id="metas-ranking-dimensao">${dimensaoRanking}</th><th>Jovens realizados</th><th>Meta de jovens</th><th>Atingimento</th>`
          : `<th id="metas-ranking-dimensao">${dimensaoRanking}</th><th>Faturado</th><th>Meta</th><th>Atingimento</th>`;
      }

      // Agrupa "Polos Curitiba" dentro de "Curitiba" apenas na visão Matriz.
      // Assim, o total geral continua somando cada linha original uma única vez.
      const porSubsede = {};
      registrosDoMes.forEach(r => {
        let chave = (tipo === "Polos" ? r.local_atendimento : r.subsede) || "Sem identificação";
        if (tipo === "Matriz" && normalize(chave) === "polos curitiba") chave = "Curitiba";

        const a = porSubsede[chave] || (porSubsede[chave] = { s: chave, f: 0, mf: 0, j: 0, mj: 0, t: 0, n: 0 });
        a.f += Number(r.faturado) || 0;
        a.mf += Number(r.meta_faturamento) || 0;
        a.j += Number(r.numero_jovens) || 0;
        a.mj += Number(r.meta_numero_jovens) || 0;
        a.t += Number(r.ticket_medio) || 0;
        a.n++;
      });

      renderizarRankAtingimento("metas", meses, mes, m => {
        const g = {};
        metasAprendizRegistros.forEach(r => {
          if (String(r.data_referencia).slice(0, 10) !== m || !metasNoFiltro(r, subsede, tipo) || (unidade && r.local_atendimento !== unidade)) return;
          // Polos Curitiba soma dentro de Curitiba E também aparece numa linha própria (só para acompanhar).
          const chave = (tipo === "Polos" ? r.local_atendimento : subsedePadrao(r.subsede)) || "Sem identificação";
          const chaves = tipo !== "Polos" && normalize(chave) === "polos curitiba" ? [chave, "Curitiba"] : [chave];
          chaves.forEach(k => {
            const a = g[k] || (g[k] = { nome: k, estado: estadoDaSubsede(k), f: 0, mf: 0, j: 0, mj: 0, parte: k === chave && chaves.length > 1 ? "Curitiba" : null });
            a.f += Number(r.faturado) || 0; a.mf += Number(r.meta_faturamento) || 0; a.j += Number(r.numero_jovens) || 0; a.mj += Number(r.meta_numero_jovens) || 0;
          });
        });
        return Object.values(g);
      });

      const ranking = Object.values(porSubsede);
      const modoRankingAtual = $("metas-ranking-modo")?.value || "faturamento";
      ranking.sort((a, b) => modoRankingAtual === "aprendiz"
        ? metasPercentual(b.j, b.mj) - metasPercentual(a.j, a.mj)
        : metasPercentual(b.f, b.mf) - metasPercentual(a.f, a.mf));
      const rf = $("metas-ranking-faturamento");
      if (rf) {
        rf.innerHTML = modoRankingAtual === "aprendiz"
          ? ranking.map(r =>
              `<tr><td>${metasEscapar(r.s)}</td><td>${metasNumero(r.j)}</td><td>${metasNumero(r.mj)}</td><td>${metasPercentual(r.j, r.mj).toFixed(1)}%</td></tr>`
            ).join("") || '<tr><td colspan="4">Sem dados para os filtros selecionados.</td></tr>'
          : ranking.map(r =>
              `<tr><td>${metasEscapar(r.s)}</td><td>${metasMoeda(r.f)}</td><td>${metasMoeda(r.mf)}</td><td>${metasPercentual(r.f, r.mf).toFixed(1)}%</td></tr>`
            ).join("") || '<tr><td colspan="4">Sem dados para os filtros selecionados.</td></tr>';
      }

      ranking.sort((a, b) => (b.t / Math.max(1, b.n)) - (a.t / Math.max(1, a.n)));
      const rt = $("metas-ranking-ticket");
      if (rt) {
        rt.innerHTML = ranking.map(r =>
          `<tr><td>${metasEscapar(r.s)}</td><td>${metasMoeda(r.t / Math.max(1, r.n))}</td><td>${metasNumero(r.j)}</td></tr>`
        ).join("") || '<tr><td colspan="3">Sem dados para os filtros selecionados.</td></tr>';
      }
      metasRenderizarTicketMensal(meses.filter(m => !mes || m <= mes).slice(-12), subsede, unidade, tipo);
      renderizarCrescimentoAgGe();
    }

    // Ticket médio mês a mês = faturamento ÷ jovens. Uma linha por subsede (ou polo) e o total consolidado em cima.
    // Crescimento mês a mês: AG (Metas do Aprendiz, Matriz) e GE (Metas Estágio), cada um na sua aba.
    // "Todas as subsedes" = total somado; "Todas, uma linha por subsede" compara as subsedes.
    // Polos Curitiba entra em Curitiba (igual ao cartão e ao placar).
    const crescGraficos = {}, crescIniciado = {};
    function renderizarCrescimentoAgGe() { renderizarCrescimento("ag"); renderizarCrescimento("ge"); }
    function renderizarCrescimento(pre) {
      const canvas = $(`${pre}-cresc-canvas`), sel = $(`${pre}-cresc-subsede`);
      if (!canvas || !sel) return;
      if (!crescIniciado[pre]) {
        crescIniciado[pre] = true;
        ["subsede", "indicador", "modo"].forEach(k => $(`${pre}-cresc-${k}`)?.addEventListener("change", () => renderizarCrescimento(pre)));
      }
      const canon = nome => { const n = subsedePadrao(String(nome || "").trim()) || "Sem identificação"; return normalize(n) === "polos curitiba" ? "Curitiba" : n; };
      const tipo = $("metas-tipo")?.value || "Matriz";
      const base = pre === "ag"
        ? (normalize(tipo) === "polos" ? [] : metasAprendizRegistros.map(r => ({ m: String(r.data_referencia).slice(0, 7), s: canon(r.subsede), f: Number(r.faturado) || 0, j: Number(r.numero_jovens) || 0 })))
        : (typeof metasEstagioRegistros !== "undefined" ? metasEstagioRegistros : []).map(r => ({ m: String(r.data).slice(0, 7), s: canon(r.unidade), f: Number(r.faturado) || 0, j: Number(r.numero_jovens) || 0 }));
      const nomes = [...new Set(base.map(x => x.s))].sort((a, b) => a.localeCompare(b, "pt-BR"));
      const atual = sel.value;
      sel.replaceChildren(new Option("★ Todas as subsedes (total)", ""), new Option("☰ Todas, uma linha por subsede", "__cada"), ...nomes.map(n => new Option(n, n)));
      sel.value = [...sel.options].some(o => o.value === atual) ? atual : "";
      const sub = sel.value, ind = $(`${pre}-cresc-indicador`)?.value || "j", modo = $(`${pre}-cresc-modo`)?.value || "valor";
      const cada = sub === "__cada";
      const meses = [...new Set(base.filter(x => cada || !sub || x.s === sub).map(x => x.m))].filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
      const serieDe = filtro => meses.map(m => { const rr = base.filter(x => x.m === m && filtro(x)); return rr.length ? rr.reduce((t, x) => t + x[ind], 0) : null; });
      const nomesMes = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
      const rot = meses.map(m => `${nomesMes[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`);
      const dinheiro = ind === "f", sigla = pre === "ag" ? "AG" : "GE";
      const fmt = v => v == null ? "—" : dinheiro ? (v >= 1e6 ? `R$ ${(v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi` : `R$ ${(v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`) : Math.round(v).toLocaleString("pt-BR");
      const pctTxt = p => p == null ? "—" : `${p >= 0 ? "+" : ""}${p.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
      // diferença em quantidade (ou em reais): "+272 jovens", "−5 estagiários", "+R$ 12,3 mil"
      const unidade = pre === "ag" ? "jovens" : "estagiários";
      const difTxt = d => d == null ? "" : `${d >= 0 ? "+" : "−"}${dinheiro ? fmt(Math.abs(d)) : `${Math.round(Math.abs(d)).toLocaleString("pt-BR")} ${Math.round(Math.abs(d)) === 1 ? unidade.replace(/s$/, "") : unidade}`}`;
      const primeiro = arr => arr.find(v => v != null && v > 0), ultimo = arr => [...arr].reverse().find(v => v != null);
      const varMes = arr => arr.map((v, i) => { const ant = arr[i - 1]; return v != null && ant ? (v / ant - 1) * 100 : null; });
      const acum = arr => { const a = primeiro(arr); return arr.map(v => v == null || !a ? null : Math.round((v / a - 1) * 1000) / 10); };
      const total = serieDe(x => cada || !sub || x.s === sub);
      // cartões: último mês, crescimento no período, melhor e pior mês
      const vm = varMes(total), a0 = primeiro(total), z = ultimo(total);
      const cP = a0 && z != null ? (z / a0 - 1) * 100 : null;
      let iMax = -1, iMin = -1; vm.forEach((v, i) => { if (v == null) return; if (iMax < 0 || v > vm[iMax]) iMax = i; if (iMin < 0 || v < vm[iMin]) iMin = i; });
      const chip = (rotulo, valor, sub2, b, cls = "", cor = "#245b91") => `<div class="ag-ge-chip ${cls}" style="--cor:${cor}"><span>${rotulo}</span><strong>${valor}</strong><small>${sub2}</small>${b}</div>`;
      const nomeSel = cada || !sub ? "todas as subsedes" : sub;
      $(`${pre}-cresc-resumo`).innerHTML = meses.length ? [
        chip(`${sigla} · ${rot.at(-1) || ""}`, fmt(z), nomeSel, "", "", pre === "ag" ? "#245b91" : "#2bb3a3"),
        chip("Crescimento no período", `${pctTxt(cP)} <em>${a0 && z != null ? difTxt(z - a0) : ""}</em>`, `${rot[total.indexOf(a0)] || ""}: ${fmt(a0)} → ${rot.at(-1)}: ${fmt(z)}`, "", "total", "#e29a2d"),
        chip("Melhor mês", iMax >= 0 ? rot[iMax] : "—", iMax >= 0 ? `${pctTxt(vm[iMax])} · ${difTxt(total[iMax] - total[iMax - 1])} vs. mês anterior` : "", "", "", "#1f9d6b"),
        chip("Pior mês", iMin >= 0 ? rot[iMin] : "—", iMin >= 0 ? `${pctTxt(vm[iMin])} · ${difTxt(total[iMin] - total[iMin - 1])} vs. mês anterior` : "", "", "", "#d6574f")
      ].join("") : "";
      const aviso = [];
      if (pre === "ag" && normalize(tipo) === "polos") aviso.push("Escolha Tipo de unidade = Matriz para ver o crescimento da subsede inteira.");
      if (!base.length) aviso.push(pre === "ge" ? "Sem dados de Metas Estágio carregados." : "Sem dados carregados.");
      $(`${pre}-cresc-aviso`).textContent = aviso.join(" ");
      if (typeof Chart === "undefined") return;
      crescGraficos[pre]?.destroy?.();
      const fonte = "Manrope, 'Segoe UI', Arial, sans-serif", COR = pre === "ag" ? "#245b91" : "#1f9d8f";
      const paleta = ["#245b91", "#2bb3a3", "#e29a2d", "#d6574f", "#9b6bd6", "#1f9d6b", "#c9a227", "#e57aa6", "#5b8fd6", "#b56b3a", "#17365d", "#8f9cab", "#38c08a", "#f08a4b"];
      let datasets;
      if (cada) {
        datasets = nomes.map((n, k) => { const v = serieDe(x => x.s === n); return { label: n, _v: v, data: modo === "acum" ? acum(v) : v, borderColor: paleta[k % paleta.length], backgroundColor: paleta[k % paleta.length], borderWidth: 2.2, tension: .35, spanGaps: true, pointRadius: 2.5, pointHoverRadius: 6, fill: false }; })
          .filter(d => d._v.some(v => v != null));
      } else {
        datasets = [{ label: `${sigla} · ${nomeSel}`, _v: total, data: modo === "acum" ? acum(total) : total, borderColor: COR, borderWidth: 3.5, tension: .38, spanGaps: true, fill: true,
          backgroundColor: ctx => { const ar = ctx.chart.chartArea; if (!ar) return "rgba(36,91,145,.1)"; const g = ctx.chart.ctx.createLinearGradient(0, ar.top, 0, ar.bottom); g.addColorStop(0, COR + "44"); g.addColorStop(1, COR + "05"); return g; },
          pointRadius: 5, pointHoverRadius: 8, pointBackgroundColor: vm.map(v => v == null ? "#fff" : v >= 0 ? "#1f9d6b" : "#d6574f"), pointBorderColor: "#fff", pointBorderWidth: 2 }];
      }
      crescGraficos[pre] = new Chart(canvas, {
        type: "line",
        data: { labels: rot, datasets },
        options: { responsive: true, maintainAspectRatio: false, interaction: { mode: cada ? "nearest" : "index", intersect: false },
          layout: { padding: { top: cada ? 34 : 56, right: cada ? 150 : 22, left: 12 } },
          plugins: {
            legend: { display: cada, position: "bottom", labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 8, padding: 12, color: "#17365d", font: { family: fonte, weight: "700", size: 11.5 } } },
            datalabels: cada
              ? { display: ctx => ctx.dataIndex === ctx.dataset.data.length - 1 ? "auto" : false, align: "right", anchor: "center", offset: 6, clamp: false, color: ctx => ctx.dataset.borderColor, font: { family: fonte, weight: "800", size: 10.5 },
                  formatter: (v, ctx) => { if (v == null) return ""; const q = ctx.dataset._v[ctx.dataIndex], a = primeiro(ctx.dataset._v); return `${ctx.dataset.label.split(" ")[0]} ${fmt(q)}${a ? ` (${pctTxt((q / a - 1) * 100)})` : ""}`; } }
              : { display: true, align: "top", anchor: "end", offset: 5, clamp: true, textAlign: "center",
                  color: ctx => { const p = vm[ctx.dataIndex]; return modo === "acum" ? "#17365d" : p == null ? "#17365d" : p >= 0 ? "#16835b" : "#b42318"; },
                  font: { family: fonte, weight: "800", size: 11 },
                  formatter: (v, ctx) => {
                    if (v == null) return "";
                    const i = ctx.dataIndex, q = total[i];
                    if (modo === "acum") { const a = primeiro(total); return a ? [fmt(q), pctTxt(v), difTxt(q - a)] : fmt(q); }
                    const p = vm[i], ant = total[i - 1];
                    return p == null ? fmt(v) : [fmt(v), `${p >= 0 ? "▲" : "▼"} ${Math.abs(p).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`, difTxt(v - ant)];
                  } },
            tooltip: { backgroundColor: "#102744", padding: 10, cornerRadius: 8, titleFont: { family: fonte, weight: "800" }, bodyFont: { family: fonte },
              callbacks: { label: x => { const v = x.dataset._v[x.dataIndex], ant = x.dataset._v[x.dataIndex - 1];
                return ` ${x.dataset.label}: ${fmt(v)}${v != null && ant ? ` (${pctTxt((v / ant - 1) * 100)} · ${difTxt(v - ant)} vs. mês anterior)` : ""}${modo === "acum" && x.raw != null ? ` · ${pctTxt(x.raw)} desde o 1º mês` : ""}`; } } } },
          scales: { y: { display: false, grace: "24%", beginAtZero: false },
            x: { grid: { display: false }, border: { display: false }, ticks: { color: "#5b6b80", font: { family: fonte, weight: "700", size: 11.5 } } } } }
      });
    }

    function metasRenderizarTicketMensal(meses, subsede, unidade, tipo) {
      const corpo = $("metas-ticket-mensal-corpo"), cabeca = $("metas-ticket-mensal-cabeca");
      if (!corpo || !cabeca) return;
      const rotulo = m => new Date(m + "T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(". de ", "/").replace(" de ", "/").replace(".", "");
      const linhas = new Map(), total = new Map();
      metasAprendizRegistros.forEach(r => {
        const m = String(r.data_referencia).slice(0, 10);
        if (!meses.includes(m) || !metasNoFiltro(r, subsede, tipo) || (unidade && r.local_atendimento !== unidade)) return;
        let chave = (tipo === "Polos" ? r.local_atendimento : r.subsede) || "Sem identificação";
        if (tipo === "Matriz" && normalize(chave) === "polos curitiba") chave = "Curitiba";
        if (!linhas.has(chave)) linhas.set(chave, new Map());
        [linhas.get(chave), total].forEach(mapa => {
          const x = mapa.get(m) || { f: 0, j: 0 };
          x.f += Number(r.faturado) || 0; x.j += Number(r.numero_jovens) || 0;
          mapa.set(m, x);
        });
      });
      const tk = x => x && x.j > 0 ? x.f / x.j : null;
      const moeda = v => v == null ? "—" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(v);
      const variacao = mapa => { const a = tk(mapa.get(meses.at(-1))), b = tk(mapa.get(meses.at(-2))); return a != null && b > 0 ? a / b - 1 : null; };
      const varTxt = v => v == null ? "—" : `<span class="${v > 0 ? "pj-sobe" : v < 0 ? "pj-cai" : ""}">${v > 0 ? "+" : ""}${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span>`;
      const est = $("metas-estado")?.value || "";
      const nomeTotal = unidade ? unidade : subsede ? `${subsede} — total` : est ? `Total ${NOME_ESTADO_SUBSEDE[est]}` : "Total — todas as subsedes";
      cabeca.innerHTML = `<tr><th>${tipo === "Polos" ? "Unidade / Polo" : "Subsede"}</th>${meses.map(m => `<th>${rotulo(m)}</th>`).join("")}<th>Variação<br><small>último mês</small></th></tr>`;
      const linhaHtml = (nome, mapa, classe = "") => `<tr class="${classe}"><td>${classe ? `<strong>${metasEscapar(nome)}</strong>` : metasEscapar(nome)}</td>${meses.map(m => `<td>${moeda(tk(mapa.get(m)))}</td>`).join("")}<td>${varTxt(variacao(mapa))}</td></tr>`;
      const ordenadas = [...linhas.entries()].sort((a, b) => a[0].localeCompare(b[0], "pt-BR"));
      corpo.innerHTML = meses.length && linhas.size
        ? linhaHtml(nomeTotal, total, "metas-linha-total") + (linhas.size > 1 ? ordenadas.map(([n, m]) => linhaHtml(n, m)).join("") : "")
        : `<tr><td colspan="${meses.length + 2}">Sem dados para os filtros selecionados.</td></tr>`;
    }

    // Ranking de atingimento de metas (Metas do Aprendiz e Metas Estágio).
    // grupos(mes) devolve [{ nome, f, mf, j, mj }] já com os filtros da tela; o ranking compara o mês escolhido,
    // mostra a posição no mês anterior (seta) e as bolinhas dos últimos 3 meses.
    const rankOrdem = {};
    function renderizarRankAtingimento(pre, meses, mesAtual, grupos, nomeJovens = "Jovens") {
      const lista = $(`${pre}-rank-ating-lista`);
      if (!lista) return;
      const painel = $(`${pre}-rank-ating`);
      if (!painel.dataset.ligado) {
        painel.dataset.ligado = "1";
        painel.querySelectorAll("[data-rank-ordem]").forEach(b => b.addEventListener("click", () => {
          rankOrdem[pre] = b.dataset.rankOrdem;
          painel.querySelectorAll("[data-rank-ordem]").forEach(x => { const on = x === b; x.classList.toggle("ativo", on); x.setAttribute("aria-pressed", on); });
          renderizarRankAtingimento(pre, meses, mesAtual, grupos, nomeJovens);
        }));
      }
      const ordem = rankOrdem[pre] || "geral";
      const calc = mes => (grupos(mes) || []).map(g => {
        const pf = g.mf > 0 ? g.f / g.mf : null, pj = g.mj > 0 ? g.j / g.mj : null;
        const vs = [pf, pj].filter(v => v != null);
        return { ...g, pf, pj, geral: vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null };
      }).filter(g => g.geral != null);
      const chaveOrd = g => ordem === "fat" ? g.pf : ordem === "jov" ? g.pj : g.geral;
      const ordenar = arr => arr.slice().sort((a, b) => (chaveOrd(b) ?? -1) - (chaveOrd(a) ?? -1) || a.nome.localeCompare(b.nome, "pt-BR"));
      const idx = meses.indexOf(mesAtual), atual = ordenar(calc(mesAtual));
      const antes = idx > 0 ? ordenar(calc(meses[idx - 1])) : [];
      const posAntes = new Map(antes.map((g, i) => [g.nome, i]));
      const hist = meses.slice(Math.max(0, idx - 2), idx + 1).map(m => new Map(calc(m).map(g => [g.nome, chaveOrd(g)])));
      const nivel = a => a == null ? "sem" : a >= 1 ? "ok" : a >= .95 ? "quase" : "abaixo";
      const p100 = a => a == null ? "—" : `${a < 1 ? Math.min(99.9, Math.floor(a * 1000) / 10) : Math.round(a * 1000) / 10}%`.replace(".", ",");
      const barra = (rot, a, real, meta, moeda) => `<div class="rank-ating-ind"><span class="rank-ating-rot">${rot}</span>
        <span class="rank-ating-trilho"><i class="${nivel(a)}" style="width:${Math.min(100, Math.max(2, (a || 0) * 100))}%"></i>${a != null && a > 1 ? `<b class="rank-ating-mais" title="Passou da meta">+</b>` : ""}</span>
        <strong class="${nivel(a)}">${p100(a)}</strong><small>${moeda ? metasMoeda(real) : metasNumero(real)} de ${moeda ? metasMoeda(meta) : metasNumero(meta)}</small></div>`;
      const bateu = g => [g.pf, g.pj].filter(v => v != null && v >= 1).length;
      const contam = atual.filter(g => !g.parte); // a linha dos Polos não conta duas vezes no resumo
      const ambas = contam.filter(g => bateu(g) === 2).length, uma = contam.filter(g => bateu(g) === 1).length;
      $(`${pre}-rank-ating-resumo`).innerHTML = atual.length
        ? `${contam.length} unidade(s) em ${metasMesLabelSeguro(mesAtual)} · <b class="ok">${ambas} bateram as 2 metas</b> · <b class="quase">${uma} bateram 1</b> · <b class="abaixo">${contam.length - ambas - uma} não bateram</b>`
        : "Sem metas cadastradas para os filtros escolhidos.";
      const medalha = i => i < 3 ? `<span class="rank-ating-medalha m${i + 1}">${i + 1}º</span>` : `<span class="rank-ating-pos">${i + 1}º</span>`;
      lista.innerHTML = atual.map((g, i) => {
        const pa = posAntes.get(g.nome), mov = pa == null ? `<span class="rank-ating-mov novo">novo</span>` : pa > i ? `<span class="rank-ating-mov sobe">▲ ${pa - i}</span>` : pa < i ? `<span class="rank-ating-mov cai">▼ ${i - pa}</span>` : `<span class="rank-ating-mov igual">=</span>`;
        const b = bateu(g), selo = b === 2 ? `<span class="rank-ating-selo ok">✓ Bateu as 2 metas</span>` : b === 1 ? `<span class="rank-ating-selo quase">Bateu 1 meta</span>` : `<span class="rank-ating-selo abaixo">Abaixo da meta</span>`;
        const bolas = hist.map((mp, k) => { const v = mp.get(g.nome); return `<i class="rank-ating-bola ${nivel(v)}" title="${metasMesLabelSeguro(meses[Math.max(0, idx - 2) + k])}: ${p100(v)}"></i>`; }).join("");
        return `<li class="rank-ating-item ${i < 3 ? "topo" : ""}">
          <div class="rank-ating-esq">${medalha(i)}${mov}</div>
          <div class="rank-ating-nome"><strong>${metasEscapar(g.nome)}</strong>${g.estado ? `<span class="rank-ating-uf">${metasEscapar(g.estado)}</span>` : ""}${g.parte ? `<span class="rank-parte">já somado em ${metasEscapar(g.parte)}</span>` : ""}<div>${selo}<span class="rank-ating-bolas" title="Últimos 3 meses">${bolas}</span></div></div>
          <div class="rank-ating-barras">${barra("Faturamento", g.pf, g.f, g.mf, true)}${barra(nomeJovens, g.pj, g.j, g.mj, false)}</div>
          <div class="rank-ating-geral ${nivel(chaveOrd(g))}"><span>${ordem === "fat" ? "Faturamento" : ordem === "jov" ? nomeJovens : "Geral"}</span><strong>${p100(chaveOrd(g))}</strong></div>
        </li>`;
      }).join("") || `<li class="rank-ating-vazio">Sem metas cadastradas para os filtros escolhidos.</li>`;
      renderizarPlacarMetas(pre, painel, meses, mesAtual, calc, ordem, nomeJovens);
    }

    // Placar do ano: soma, mês a mês (de janeiro até o mês escolhido), quantas vezes cada unidade bateu a meta.
    function renderizarPlacarMetas(pre, painel, meses, mesAtual, calc, ordem, nomeJovens) {
      let caixa = $(`${pre}-rank-placar`);
      if (!caixa) {
        caixa = document.createElement("div");
        caixa.className = "rank-placar"; caixa.id = `${pre}-rank-placar`;
        painel.querySelector(".rank-ating-lista")?.before(caixa);
      }
      const ano = String(mesAtual || "").slice(0, 4);
      const periodo = meses.filter(m => String(m).slice(0, 4) === ano && m <= mesAtual).sort();
      const por = new Map();
      periodo.forEach((m, k) => calc(m).forEach(g => {
        const u = por.get(g.nome) || { nome: g.nome, estado: g.estado, parte: g.parte, fat: 0, jov: 0, ambas: 0, meses: 0, cel: new Array(periodo.length).fill(null) };
        const bf = g.pf != null && g.pf >= 1, bj = g.pj != null && g.pj >= 1;
        u.fat += bf; u.jov += bj; u.ambas += bf && bj; u.meses++;
        u.cel[k] = { n: bf + bj, de: (g.pf != null) + (g.pj != null), pf: g.pf, pj: g.pj };
        por.set(g.nome, u);
      }));
      // Só entra quem tem meta no mês escolhido (unidade encerrada, como Chapecó no Estágio, sai do placar).
      const ativasNoMes = new Set(calc(mesAtual).map(g => g.nome));
      [...por.keys()].forEach(k => { if (!ativasNoMes.has(k)) por.delete(k); });
      const total = u => u.fat + u.jov;
      const chave = u => ordem === "fat" ? u.fat : ordem === "jov" ? u.jov : total(u);
      const lista = [...por.values()].sort((a, b) => chave(b) - chave(a) || b.ambas - a.ambas || a.nome.localeCompare(b.nome, "pt-BR"));
      if (!lista.length) { caixa.innerHTML = ""; return; }
      const curto = m => metasMesLabelSeguro(m).split("/")[0];
      const pct = a => a == null ? "—" : `${(Math.round(a * 1000) / 10).toLocaleString("pt-BR")}%`;
      const maxN = Math.max(1, ...lista.map(chave));
      const titulo = ordem === "fat" ? "metas de faturamento batidas" : ordem === "jov" ? `metas de ${nomeJovens.toLowerCase()} batidas` : "metas batidas (faturamento + " + nomeJovens.toLowerCase() + ")";
      const medalha = i => i < 3 ? `<span class="rank-ating-medalha m${i + 1}">${i + 1}º</span>` : `<span class="rank-ating-pos">${i + 1}º</span>`;
      caixa.innerHTML = `<div class="rank-placar-topo"><h4>🏆 Placar do ano — quantas vezes bateu a meta</h4>
          <p>${periodo.length} mês(es): ${metasMesLabelSeguro(periodo[0])} a ${metasMesLabelSeguro(periodo.at(-1))} · ordenado por ${titulo}</p></div>
        <div class="rank-placar-legenda">
          <div><b>Faturamento</b><span>Em quantos meses a unidade <strong>bateu a meta de faturamento</strong>. Ex.: "6 de 11" = bateu em 6 dos 11 meses.</span></div>
          <div><b>${metasEscapar(nomeJovens)}</b><span>Em quantos meses <strong>bateu a meta de ${metasEscapar(nomeJovens.toLowerCase())}</strong> (quantidade).</span></div>
          <div><b>Bateu as 2</b><span>Em quantos meses bateu <strong>as duas metas no mesmo mês</strong> (quadrinho verde).</span></div>
          <div class="destaque"><b>Total (número grande)</b><span>É a <strong>soma</strong>: Faturamento + ${metasEscapar(nomeJovens)}. Ex.: 6 + 8 = <strong>14 metas batidas</strong>. O máximo é ${periodo.length * 2} (2 metas × ${periodo.length} meses).</span></div>
        </div>
        <div class="rank-placar-cabeca" aria-hidden="true"><span></span><span>Unidade · mês a mês</span><span>Faturamento · ${metasEscapar(nomeJovens)} · Bateu as 2</span><span>Total = soma</span></div>
        <ol class="rank-placar-lista">${lista.map((u, i) => `<li class="rank-placar-item ${i < 3 ? "topo" : ""}">
          <div class="rank-placar-pos">${medalha(i)}</div>
          <div class="rank-placar-nome"><strong>${metasEscapar(u.nome)}</strong>${u.estado ? `<span class="rank-ating-uf">${metasEscapar(u.estado)}</span>` : ""}${u.parte ? `<span class="rank-parte">já somado em ${metasEscapar(u.parte)}</span>` : ""}
            <div class="rank-placar-meses">${u.cel.map((c, k) => `<span class="rank-placar-mes ${c == null ? "sem" : c.n === 2 ? "ok" : c.n === 1 ? "quase" : "abaixo"}" title="${metasMesLabelSeguro(periodo[k])}: ${c == null ? "sem meta" : `faturamento ${pct(c.pf)} · ${nomeJovens.toLowerCase()} ${pct(c.pj)}`}">${curto(periodo[k])}</span>`).join("")}</div></div>
          <div class="rank-placar-contas">
            <span class="${ordem === "fat" ? "ativo" : ""}"><b>${u.fat}</b> de ${u.meses}<small>Faturamento</small></span>
            <span class="${ordem === "jov" ? "ativo" : ""}"><b>${u.jov}</b> de ${u.meses}<small>${metasEscapar(nomeJovens)}</small></span>
            <span><b>${u.ambas}</b><small>Bateu as 2</small></span>
          </div>
          <div class="rank-placar-total"><div class="rank-placar-barra"><i style="width:${Math.max(4, chave(u) / maxN * 100)}%"></i></div><strong>${chave(u)}</strong><small>${ordem === "geral" ? `${u.fat} + ${u.jov} = ${total(u)} ${total(u) === 1 ? "meta batida" : "metas batidas"}` : chave(u) === 1 ? "meta batida" : "metas batidas"}</small></div>
        </li>`).join("")}</ol>
        <p class="rank-ating-nota">Cada quadrinho é um mês: verde = bateu as 2 metas · laranja = bateu 1 · vermelho = não bateu · cinza = sem meta. Passe o mouse para ver os %.</p>
        <h4 class="rank-placar-mesmo">Ranking do mês de ${metasMesLabelSeguro(mesAtual)}</h4>`;
    }
    function metasMesLabelSeguro(m) {
      const d = new Date(String(m).slice(0, 7) + "-01T12:00:00");
      return isNaN(d) ? String(m || "") : d.toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(". de ", "/").replace(" de ", "/").replace(".", "");
    }

    // Realizado × meta: barras do realizado (verde = bateu a meta, laranja = 95–99%, vermelho = abaixo),
    // a meta como linha tracejada, e em cima de cada barra o valor e o % da meta. Sem números na lateral.
    const graficosRealMeta = {};
    function desenharRealizadoMeta(id, meses, real, meta, moeda, nomeReal) {
      const canvas = $(id);
      if (!canvas || !window.Chart) return;
      graficosRealMeta[id]?.destroy?.();
      const VERDE = "#1f9d6b", LARANJA = "#e29a2d", VERMELHO = "#d6574f", META = "#17365d";
      const ating = meses.map((_, i) => Number(meta[i]) > 0 && real[i] != null ? Number(real[i]) / Number(meta[i]) : null);
      const corDe = (a, alfa = "") => (a == null ? "#7f9cc0" : a >= 1 ? VERDE : a >= .95 ? LARANJA : VERMELHO) + alfa;
      const compacto = v => {
        const n = Number(v);
        if (!Number.isFinite(n)) return "";
        if (moeda) return n >= 1e6 ? `${(n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi` : `${(n / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
        return n.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
      };
      const cheio = v => moeda ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(v) : Number(v).toLocaleString("pt-BR");
      const rotulo = m => { const d = new Date(String(m).slice(0, 7) + "-01T12:00:00"); return isNaN(d) ? String(m) : d.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "") + "/" + String(d.getFullYear()).slice(2); };
      const gradiente = (ctx, i) => {
        const { chart } = ctx, a = chart.chartArea, cor = corDe(ating[i]);
        if (!a) return cor;
        const g = chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
        g.addColorStop(0, cor); g.addColorStop(1, cor + "99");
        return g;
      };
      const etiquetas = {
        id: "etiquetasRealMeta",
        afterDatasetsDraw(chart) {
          const { ctx } = chart, barras = chart.getDatasetMeta(1);
          if (barras.hidden) return;
          const larg = barras.data[0]?.width || 30;
          ctx.save();
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          const area = chart.chartArea, chipY = area.top - 16;
          barras.data.forEach((bar, i) => {
            const v = Number(real[i]);
            if (!Number.isFinite(v)) return;
            const a = ating[i], fonte = larg < 34 ? 9.5 : 10.5;
            // Valor dentro da barra (no topo); se a barra for baixa, logo acima dela.
            ctx.font = `700 ${fonte}px Manrope, Arial, sans-serif`;
            const dentro = bar.base - bar.y > 34;
            ctx.fillStyle = dentro ? "#ffffff" : "#17365d";
            ctx.textBaseline = dentro ? "top" : "bottom";
            ctx.fillText(compacto(v), bar.x, dentro ? bar.y + 10 : bar.y - 4, Math.max(larg - 4, 30));
            // % da meta numa faixa no alto, alinhada com cada mês.
            if (a != null) {
              const txt = `${a < 1 ? Math.min(99, Math.round(a * 100)) : Math.round(a * 100)}%`; // 99,6% não aparece como 100%
              ctx.font = `800 ${fonte}px Manrope, Arial, sans-serif`;
              const w = Math.min(ctx.measureText(txt).width + 12, Math.max(larg + 6, 34)), h = 18;
              ctx.fillStyle = corDe(a, "1f");
              ctx.beginPath();
              if (ctx.roundRect) ctx.roundRect(bar.x - w / 2, chipY - h / 2, w, h, 9); else ctx.rect(bar.x - w / 2, chipY - h / 2, w, h);
              ctx.fill();
              ctx.fillStyle = corDe(a);
              ctx.textBaseline = "middle";
              ctx.fillText(txt, bar.x, chipY + .5, w);
            }
          });
          ctx.restore();
        }
      };
      const maximo = Math.max(...real.map(Number).filter(Number.isFinite), ...meta.map(Number).filter(Number.isFinite), 1);
      graficosRealMeta[id] = new Chart(canvas, {
        type: "bar",
        data: {
          labels: meses.map(rotulo),
          datasets: [
            { type: "line", label: "Meta", data: meta.map(v => Number(v) > 0 ? Number(v) : null), order: 0,
              borderColor: META, borderWidth: 2, borderDash: [6, 4], pointRadius: 3.5, pointBackgroundColor: "#fff", pointBorderColor: META, pointBorderWidth: 2,
              pointStyle: "circle", tension: 0, spanGaps: true, datalabels: { display: false } },
            { type: "bar", label: nomeReal, data: real, order: 1,
              backgroundColor: ctx => gradiente(ctx, ctx.dataIndex), borderRadius: { topLeft: 8, topRight: 8 }, borderSkipped: "bottom",
              maxBarThickness: 46, categoryPercentage: .78, barPercentage: .82, datalabels: { display: false } }
          ]
        },
        plugins: [etiquetas],
        options: {
          responsive: true, maintainAspectRatio: false, animation: { duration: 350 },
          interaction: { mode: "index", intersect: false },
          layout: { padding: { top: 34, left: 6, right: 6 } },
          scales: {
            x: { grid: { display: false }, border: { display: false }, ticks: { color: "#5b6b80", font: { family: "Manrope", size: 11.5, weight: "700" } } },
            y: { display: false, beginAtZero: true, max: maximo * 1.06 }
          },
          plugins: {
            datalabels: { display: false },
            legend: {
              position: "bottom",
              labels: {
                usePointStyle: true, padding: 16, boxWidth: 9, boxHeight: 9, color: "#34445a", font: { family: "Manrope", size: 12, weight: "600" },
                generateLabels: () => [
                  { text: "Bateu a meta", fillStyle: VERDE, strokeStyle: VERDE, pointStyle: "rectRounded", lineWidth: 0, hidden: false, datasetIndex: 1 },
                  { text: "95% a 99%", fillStyle: LARANJA, strokeStyle: LARANJA, pointStyle: "rectRounded", lineWidth: 0, hidden: false, datasetIndex: 1 },
                  { text: "Abaixo de 95%", fillStyle: VERMELHO, strokeStyle: VERMELHO, pointStyle: "rectRounded", lineWidth: 0, hidden: false, datasetIndex: 1 },
                  { text: "Meta", fillStyle: "#fff", strokeStyle: META, lineWidth: 2, pointStyle: "circle", hidden: false, datasetIndex: 0 }
                ]
              },
              onClick: () => {}
            },
            tooltip: {
              backgroundColor: "#102744", padding: 12, cornerRadius: 8,
              titleFont: { family: "Manrope", weight: "700" }, bodyFont: { family: "DM Sans" },
              callbacks: {
                label: c => ` ${c.dataset.label}: ${c.raw == null ? "—" : cheio(c.raw)}`,
                afterBody: items => { const a = ating[items[0]?.dataIndex]; return a == null ? "" : `Atingimento: ${Math.round(a * 1000) / 10}% da meta`; }
              }
            }
          }
        }
      });
    }

    function metasDesenharGrafico(id, chave, labels, datasets, moeda) {
      const canvas = $(id);
      if (!canvas || !window.Chart) return;

      if (metasGraficos[chave]) metasGraficos[chave].destroy();

      // Rótulos compactos para não se sobreporem em gráficos com vários meses.
      // O tooltip continua mostrando o valor completo e preciso.
      const formatarRotulo = valor => {
        const numero = Number(valor);
        if (!Number.isFinite(numero)) return "";
        if (moeda) {
          return new Intl.NumberFormat("pt-BR", {
            style: "currency", currency: "BRL", notation: "compact",
            maximumFractionDigits: 1, minimumFractionDigits: 0
          }).format(numero);
        }
        if (Math.abs(numero) >= 1000) {
          return new Intl.NumberFormat("pt-BR", {
            notation: "compact", maximumFractionDigits: 1
          }).format(numero);
        }
        return metasNumero(numero);
      };

      const rotulosVisiveis = {
        id: "metasRotulosVisiveis",
        afterDatasetsDraw(chart) {
          const ctx = chart.ctx;
          ctx.save();
          ctx.font = "600 9px Manrope, Arial, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";

          chart.data.datasets.forEach((dataset, di) => {
            const meta = chart.getDatasetMeta(di);
            if (meta.hidden) return;

            meta.data.forEach((bar, i) => {
              const valor = Number(dataset.data[i]);
              if (!Number.isFinite(valor)) return;
              const texto = formatarRotulo(valor);
              if (!texto) return;

              // Usa a posição real da barra, em vez do tooltipPosition(),
              // para manter os rótulos dentro da área visível do gráfico.
              const horizontal = chart.options.indexAxis === "y";
              const x = horizontal
                ? Math.min(chart.width - 8, bar.x + 7)
                : Math.max(26, Math.min(chart.width - 26, bar.x));
              const y = horizontal
                ? Math.max(12, Math.min(chart.height - 8, bar.y + 3))
                : Math.max(14, bar.y - (di === 0 ? 7 : 19));
              ctx.textAlign = horizontal ? "left" : "center";
              ctx.textBaseline = horizontal ? "middle" : "bottom";
              ctx.fillStyle = di === 0 ? "#17365d" : "#527ba7";
              ctx.fillText(texto, x, y, horizontal ? 120 : 58);
            });
          });
          ctx.restore();
        }
      };

      metasGraficos[chave] = new Chart(canvas, {
        type: "bar",
        data: {
          labels: labels.map(m => new Date(m + "T12:00:00").toLocaleDateString("pt-BR", {
            month: "short", year: "2-digit"
          })),
          datasets: datasets.map((d, i) => ({
            ...d,
            backgroundColor: i === 0 ? "#17365d" : "#8db6df",
            borderColor: i === 0 ? "#102744" : "#6f9bc8",
            borderWidth: 1,
            borderRadius: 7,
            maxBarThickness: 34,
            categoryPercentage: .72,
            barPercentage: .78
          }))
        },
        plugins: [rotulosVisiveis],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: { top: 34, right: 8, left: 4, bottom: 0 } },
          plugins: {
            // Evita rótulos duplicados no meio das barras. Os valores compactos
            // continuam sendo desenhados pelo plugin personalizado rotulosVisiveis.
            datalabels: { display: false },
            legend: {
              position: "bottom",
              labels: {
                usePointStyle: true,
                pointStyle: "circle",
                padding: 20,
                boxWidth: 8,
                font: { family: "Manrope", size: 12, weight: "600" },
                color: "#34445a"
              }
            },
            tooltip: {
              backgroundColor: "#102744",
              titleFont: { family: "Manrope", weight: "700" },
              bodyFont: { family: "DM Sans" },
              padding: 12,
              cornerRadius: 8,
              callbacks: {
                label: c => c.dataset.label + ": " + (moeda ? metasMoeda(c.raw) : metasNumero(c.raw))
              }
            }
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: {
                color: "#66758a",
                font: { family: "DM Sans", size: 11, weight: "600" },
                maxRotation: 0,
                minRotation: 0,
                autoSkip: true,
                maxTicksLimit: 12
              }
            },
            y: {
              beginAtZero: true,
              grace: "20%",
              grid: { color: "#edf1f6", drawBorder: false },
              border: { display: false },
              ticks: {
                color: "#778397",
                padding: 8,
                font: { family: "DM Sans", size: 10 },
                callback: v => moeda
                  ? new Intl.NumberFormat("pt-BR", {
                      notation: "compact", style: "currency", currency: "BRL", maximumFractionDigits: 1
                    }).format(v)
                  : metasNumero(v)
              }
            }
          }
        }
      });
    }
    // ==================================================
    // NAVEGAÇÃO LATERAL — item ativo em todas as seções
    // ==================================================
    function configurarNavegacaoLateral() {
      const links = [...document.querySelectorAll(".sidebar .nav-link")];
      if (!links.length) return;

      const normalizarHash = value => {
        const hash = String(value || "").replace(/^#/, "");
        if (!hash) return "inicio";
        // O link "Meus dashboards" aponta para uma seção dentro da visão geral.
        return hash;
      };

      const definirAtivo = hash => {
        const alvo = normalizarHash(hash);
        links.forEach(link => {
          const ativo = normalizarHash(link.getAttribute("href")) === alvo ||
            (alvo === "dashboards" && link.getAttribute("href") === "#inicio");
          link.classList.toggle("active", ativo);
          if (ativo) link.setAttribute("aria-current", "page");
          else link.removeAttribute("aria-current");
        });
      };

      links.forEach(link => link.addEventListener("click", () => {
        const href = link.getAttribute("href");
        if (href?.startsWith("#")) definirAtivo(href);
      }));

      window.addEventListener("hashchange", () => definirAtivo(location.hash));

      // Também atualiza o menu conforme a seção visível durante a rolagem.
      if ("IntersectionObserver" in window) {
        const ids = links.map(link => normalizarHash(link.getAttribute("href")))
          .filter(id => id && id !== "inicio")
          .map(id => document.getElementById(id))
          .filter(Boolean);
        const observer = new IntersectionObserver(entries => {
          const visiveis = entries.filter(e => e.isIntersecting)
            .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
          if (visiveis[0]?.target?.id) definirAtivo("#" + visiveis[0].target.id);
        }, { rootMargin: "-15% 0px -65% 0px", threshold: [0, .15, .35, .6] });
        [...new Set(ids)].forEach(el => observer.observe(el));
      }

      definirAtivo(location.hash || "#inicio");
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", configurarNavegacaoLateral, { once: true });
    } else {
      configurarNavegacaoLateral();
    }


    // ==================================================
    // METAS ESTÁGIO — usa o último registro disponível de cada mês
    // ==================================================
    let metasEstagioRegistros = [];
    let metasEstagioGraficos = {};
    let metasEstagioInicializado = false;
    let metasEstagioCargaId = 0;
    let memoriaFiltrosEstagio = null, estagioFiltrosRestaurados = false;
    const METAS_ESTAGIO_TABELA = "metas_estagio";

    function configurarAcessoMetasEstagio() {
      const section = $("metas-estagio-section");
      const nav = $("metas-estagio-nav-link");
      if (!section || !nav) return;
      const allowed = currentProfile?.role === "admin" ||
        (["supervisor", "consultor"].includes(currentProfile?.role) ? moduloPermitido("metas_estagio") : Boolean(currentUser));
      section.hidden = !allowed;
      nav.hidden = !allowed;
      if (!allowed || metasEstagioInicializado) return;
      metasEstagioInicializado = true;
      $("estagio-mes")?.addEventListener("change", renderizarMetasEstagio);
      $("estagio-unidade")?.addEventListener("change", renderizarMetasEstagio);
      $("estagio-estado")?.addEventListener("change", () => { estagioPreencherUnidades(); renderizarMetasEstagio(); });
      memoriaFiltrosEstagio = lembrarFiltros("metas-estagio", ["estagio-estado", "estagio-unidade"]);
      $("metas-estagio-atualizar")?.addEventListener("click", carregarMetasEstagio);
      $("estagio-exportar")?.addEventListener("click", exportarMetasEstagio);
      carregarMetasEstagio();
    }

    function estagioMoeda(v) {
      return new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL",maximumFractionDigits:2}).format(Number(v)||0);
    }
    function estagioNumero(v) {
      return new Intl.NumberFormat("pt-BR",{maximumFractionDigits:1}).format(Number(v)||0);
    }
    function estagioPct(v,meta) { return Number(meta)>0 ? Number(v)/Number(meta)*100 : 0; }
    function estagioDataBR(v) {
      if (!v) return "—";
      const d = new Date(String(v).slice(0,10)+"T12:00:00");
      return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString("pt-BR");
    }
    function estagioMesLabel(m) {
      const d = new Date(m+"-15T12:00:00");
      return d.toLocaleDateString("pt-BR",{month:"long",year:"numeric"});
    }
    function estagioMensagem(msg, erro=false) {
      const el=$("metas-estagio-message");
      if(el){el.textContent=msg;el.style.color=erro?"#b42318":"";}
    }
    async function carregarMetasEstagio() {
      sb = window.sb || sb;
      const cargaId = ++metasEstagioCargaId;
      if (!sb) return estagioMensagem("Conexão com Supabase não encontrada.",true);
      const btn=$("metas-estagio-atualizar"); if(btn) btn.disabled=true;
      estagioMensagem("Carregando dados de Metas Estágio...");
      try {
        let rows=[], offset=0; const size=1000;
        while(true) {
          const {data,error}=await sb.from(METAS_ESTAGIO_TABELA)
            .select("id,unidade,faturado,numero_jovens,ticket_medio,meta_numero_jovens,meta_faturamento,data")
            .order("data",{ascending:true}).range(offset,offset+size-1);
          if(error) throw error;
          rows.push(...(data||[]));
          if(!data||data.length<size) break;
          offset+=size;
        }
        if (cargaId !== metasEstagioCargaId) return; // impede uma consulta antiga de sobrescrever os dados atuais
        // Descobre a data máxima em cada mês e usa somente o snapshot daquela data.
        const ultimaDataMes={};
        rows.forEach(r=>{
          const data=String(r.data||"").slice(0,10), mes=data.slice(0,7);
          if(data && (!ultimaDataMes[mes] || data>ultimaDataMes[mes])) ultimaDataMes[mes]=data;
        });
        metasEstagioRegistros=rows.filter(r=>{
          const data=String(r.data||"").slice(0,10);
          return data && ultimaDataMes[data.slice(0,7)]===data;
        });
        const meses=[...new Set(metasEstagioRegistros.map(r=>String(r.data).slice(0,7)))].sort();
        const mesSel=$("estagio-mes"), mesAnterior=mesSel?.value;
        if(mesSel){
          mesSel.replaceChildren();
          meses.slice().reverse().forEach(m=>mesSel.add(new Option(estagioMesLabel(m),m)));
          mesSel.value=meses.includes(mesAnterior)?mesAnterior:(meses.at(-1)||"");
        }
        estagioPreencherUnidades();
        if(!estagioFiltrosRestaurados){estagioFiltrosRestaurados=true;memoriaFiltrosEstagio?.restaurar();estagioPreencherUnidades();}
        renderizarMetasEstagio();
        renderizarCrescimentoAgGe();
        estagioMensagem(metasEstagioRegistros.length
          ? `${metasEstagioRegistros.length.toLocaleString("pt-BR")} registros de fechamento mensal carregados. O painel seleciona automaticamente a última data disponível de cada mês.`
          : "Nenhum registro encontrado em public.metas_estagio. Confira os dados e a política SELECT (RLS).",!metasEstagioRegistros.length);
      } catch(e) {
        if (cargaId !== metasEstagioCargaId) return;
        console.error("Metas Estágio:",e);
        estagioMensagem("Falha ao consultar metas_estagio: "+(e.message||"erro desconhecido")+". Confira a tabela e a política SELECT (RLS).",true);
      } finally {if(btn)btn.disabled=false;}
    }
    // Estado (PR, SC, EAD): filtra as unidades e os números; "Todas" = total consolidado.
    const estagioEstado = () => $("estagio-estado")?.value || "";
    const estagioNoFiltro = (r, unidade = $("estagio-unidade")?.value || "") => {
      const un = String(r.unidade || "").trim(), est = estagioEstado();
      return (!est || estadoDaSubsede(un) === est) && (!unidade || un === unidade);
    };
    function estagioPreencherUnidades() {
      const unSel=$("estagio-unidade"); if(!unSel) return;
      // Só mostra os estados que têm unidade na planilha (ex.: EAD não aparece no Estágio).
      const temUF=new Set(metasEstagioRegistros.map(r=>estadoDaSubsede(String(r.unidade||"").trim())));
      $("estagio-estado")?.querySelectorAll("option[value]").forEach(o=>{ if(o.value) o.hidden=!temUF.has(o.value); });
      const est=estagioEstado(), anterior=unSel.value;
      const unidades=[...new Set(metasEstagioRegistros.map(r=>String(r.unidade||"").trim()).filter(Boolean))]
        .filter(u=>!est||estadoDaSubsede(u)===est).sort((a,b)=>a.localeCompare(b,"pt-BR"));
      unSel.replaceChildren(new Option(est?`Todas — ${NOME_ESTADO_SUBSEDE[est]} (total)`:"Todas as unidades (total)",""));
      unidades.forEach(u=>unSel.add(new Option(`${u} · ${estadoDaSubsede(u)}`,u)));
      unSel.value=unidades.includes(anterior)?anterior:"";
    }
    function renderizarMetasEstagio() {
      const mes=$("estagio-mes")?.value||"", unidade=$("estagio-unidade")?.value||"";
      const doMes=metasEstagioRegistros.filter(r=>String(r.data||"").slice(0,7)===mes);
      const rows=doMes.filter(r=>estagioNoFiltro(r, unidade));
      const sum=(arr,k)=>arr.reduce((s,r)=>s+(Number(r[k])||0),0);
      const f=sum(rows,"faturado"), mf=sum(rows,"meta_faturamento"), j=sum(rows,"numero_jovens"), mj=sum(rows,"meta_numero_jovens");
      // TKM calculado a partir do faturamento e da quantidade de jovens/estagiários.
      // O campo ticket_medio armazenado não é usado como fonte do cálculo.
      const totalFaturado=sum(rows,"faturado");
      const totalEstagiarios=sum(rows,"numero_jovens");
      const ticket=totalEstagiarios>0?totalFaturado/totalEstagiarios:0;
      const set=(id,v)=>{const el=$(id);if(el)el.textContent=v;};
      set("estagio-faturado",estagioMoeda(f));set("estagio-faturamento-meta","Meta: "+estagioMoeda(mf));
      set("estagio-jovens",estagioNumero(j));set("estagio-jovens-meta","Meta: "+estagioNumero(mj));
      set("estagio-unidades",estagioNumero(new Set(rows.map(r=>r.unidade).filter(Boolean)).size));set("estagio-ticket",estagioMoeda(ticket));
      const pf=estagioPct(f,mf), pj=estagioPct(j,mj);
      set("estagio-faturamento-percentual",estagioNumero(pf)+"% da meta");set("estagio-jovens-percentual",estagioNumero(pj)+"% da meta");
      const bf=$("estagio-faturamento-barra"), bj=$("estagio-jovens-barra");
      aplicarCorBarraMeta(bf, pf);
      aplicarCorBarraMeta(bj, pj);
      const tbody=$("estagio-tabela-corpo");
      if(tbody){
        tbody.replaceChildren();
        if(!rows.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=8;td.textContent="Nenhum registro para os filtros selecionados.";tr.appendChild(td);tbody.appendChild(tr);}
        rows.slice().sort((a,b)=>String(a.unidade).localeCompare(String(b.unidade),"pt-BR")).forEach(r=>{
          const tr=document.createElement("tr");
          [r.unidade,NOME_ESTADO_SUBSEDE[estadoDaSubsede(r.unidade)]||"—",estagioDataBR(r.data),estagioMoeda(r.faturado),estagioMoeda(r.meta_faturamento),estagioNumero(r.numero_jovens),estagioNumero(r.meta_numero_jovens),estagioMoeda((Number(r.numero_jovens)||0)>0?(Number(r.faturado)||0)/Number(r.numero_jovens):0)].forEach(v=>{const td=document.createElement("td");td.textContent=v??"—";tr.appendChild(td);});
          tbody.appendChild(tr);
        });
      }
      const meses=[...new Set(metasEstagioRegistros.map(r=>String(r.data).slice(0,7)))].sort();
      const historico=meses.map(m=>{
        const rr=metasEstagioRegistros.filter(r=>String(r.data).slice(0,7)===m&&estagioNoFiltro(r, unidade));
        return {m:estagioMesLabel(m),f:sum(rr,"faturado"),mf:sum(rr,"meta_faturamento"),j:sum(rr,"numero_jovens"),mj:sum(rr,"meta_numero_jovens")};
      });
      desenharRealizadoMeta("estagio-grafico-faturamento", meses, historico.map(x=>x.f), historico.map(x=>x.mf), true, "Faturado");
      desenharRealizadoMeta("estagio-grafico-jovens", meses, historico.map(x=>x.j), historico.map(x=>x.mj), false, "Estagiários");
      renderizarCrescimento("ge");
      renderizarRankAtingimento("estagio", meses, mes, m => {
        const g = {};
        metasEstagioRegistros.forEach(r => {
          if (String(r.data).slice(0, 7) !== m || !estagioNoFiltro(r, unidade)) return;
          // Nome padronizado: "Grande Floripa" vira "Grande Florianópolis", "Joinville+Itajaí" vira "Joinville e Itajaí".
          // Polos Curitiba continua separado de Curitiba.
          const nome = subsedePadrao(String(r.unidade || "").trim()) || "Sem identificação";
          // Polos Curitiba soma dentro de Curitiba E também aparece numa linha própria.
          const nomes = normalize(nome) === "polos curitiba" ? [nome, "Curitiba"] : [nome];
          nomes.forEach(k => {
            const a = g[k] || (g[k] = { nome: k, estado: estadoDaSubsede(k), f: 0, mf: 0, j: 0, mj: 0, parte: k === nome && nomes.length > 1 ? "Curitiba" : null });
            a.f += Number(r.faturado) || 0; a.mf += Number(r.meta_faturamento) || 0; a.j += Number(r.numero_jovens) || 0; a.mj += Number(r.meta_numero_jovens) || 0;
          });
        });
        return Object.values(g);
      }, "Estagiários");

      // Ranking de ticket médio por unidade para o mês selecionado.
      const rankingTicket = rows.slice()
        .filter(r=>String(r.unidade||"").trim())
        .map(r=>({...r, tkm:(Number(r.numero_jovens)||0)>0?(Number(r.faturado)||0)/Number(r.numero_jovens):0}))
        .sort((a,b)=>b.tkm-a.tkm);
      desenharGraficoEstagio(
        "estagio-grafico-ticket",
        "tkm",
        rankingTicket.map((r,i)=>`${i+1}º — ${String(r.unidade||"")}`),
        [{label:"Ticket médio",data:rankingTicket.map(r=>r.tkm)}],
        "currency",
        true
      );
    }
    function desenharGraficoEstagio(id,key,labels,datasets,tipo,ranking=false) {
      const canvas=$(id);
      if(!canvas || !window.Chart) return;

      if(metasEstagioGraficos[key]) {
        metasEstagioGraficos[key].destroy();
        delete metasEstagioGraficos[key];
      }
      if(!labels.length) {
        const ctx=canvas.getContext("2d");
        if(ctx) {
          ctx.clearRect(0,0,canvas.width,canvas.height);
          ctx.save(); ctx.fillStyle="#778397"; ctx.font="14px DM Sans, Arial, sans-serif";
          ctx.textAlign="center"; ctx.fillText(ranking?"Sem dados para o mês/unidade selecionado":"Sem dados para exibir",canvas.width/2,Math.max(30,canvas.height/2)); ctx.restore();
        }
        return;
      }

      if(ranking && canvas.parentElement) {
        canvas.parentElement.style.height=Math.min(680,Math.max(280,labels.length*38))+"px";
      } else if(canvas.parentElement) {
        canvas.parentElement.style.height="350px";
      }

      const fmt=v=>tipo==="currency"?estagioMoeda(v):estagioNumero(v);
      const compacto=v=>tipo==="currency"
        ? new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL",notation:"compact",maximumFractionDigits:1}).format(Number(v)||0)
        : estagioNumero(v);
      const horizontal=ranking;

      const rotulosEstagio = {
        id:"rotulosEstagioGerar",
        afterDatasetsDraw(chart) {
          const ctx=chart.ctx;
          ctx.save();
          ctx.font=`700 ${horizontal ? 11 : 10}px DM Sans, Arial, sans-serif`;
          ctx.fillStyle="#17365d";
          chart.data.datasets.forEach((dataset,di)=>{
            const meta=chart.getDatasetMeta(di);
            if(meta.hidden) return;
            meta.data.forEach((element,index)=>{
              const value=Number(dataset.data[index]);
              if(!Number.isFinite(value) || value===0) return;
              const text=tipo==="currency"
                ? new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL",notation:"compact",maximumFractionDigits:1}).format(value)
                : estagioNumero(value);
              if(!text) return;

              if(horizontal) {
                ctx.textAlign="left";
                ctx.textBaseline="middle";
                ctx.fillText(text,Math.min(chart.width-4,element.x+7),element.y,130);
              } else {
                ctx.textAlign="center";
                ctx.textBaseline="bottom";
                ctx.fillText(text,element.x,Math.max(13,element.y-(di===0?7:19)),78);
              }
            });
          });
          ctx.restore();
        }
      };

      metasEstagioGraficos[key]=new Chart(canvas,{
        type:"bar",
        data:{labels,datasets:datasets.map((ds,i)=>({
          ...ds,
          backgroundColor:ds.backgroundColor || (i===0 ? "#91c9ee" : "#ffabc0"),
          borderColor:ds.borderColor || (i===0 ? "#559bc9" : "#df829b"),
          borderWidth:1,
          borderRadius:5,
          barPercentage:0.72,
          categoryPercentage:0.78
        }))},
        plugins:[rotulosEstagio],
        options:{
          indexAxis:horizontal?"y":"x",
          responsive:true,
          maintainAspectRatio:false,
          animation:false,
          layout:{padding:{top:horizontal?12:38,right:horizontal?145:12,left:8,bottom:8}},
          plugins:{
            legend:{position:"bottom"},
            tooltip:{callbacks:{label:ctx=>`${ctx.dataset.label}: ${fmt(ctx.raw)}`}},
            datalabels:{display:false}
          },
          scales:{
            x:{
              type:horizontal?"linear":"category",
              beginAtZero:horizontal,
              grid:{display:!horizontal},
              ticks:horizontal
                ? {callback:value=>compacto(value)}
                : {autoSkip:true,maxTicksLimit:9,maxRotation:0,minRotation:0}
            },
            y:{
              type:horizontal?"category":"linear",
              beginAtZero:!horizontal,
              grid:{display:horizontal},
              ticks:horizontal
                ? {autoSkip:false}
                : {callback:value=>compacto(value),maxTicksLimit:6}
            }
          }
        }
      });
    }

    function exportarMetasEstagio() {
      const mes=$("estagio-mes")?.value||"", unidade=$("estagio-unidade")?.value||"";
      const rows=metasEstagioRegistros.filter(r=>String(r.data||"").slice(0,7)===mes&&estagioNoFiltro(r, unidade));
      const est=estagioEstado();
      const pctDe=(a,b)=>Number(b)>0?Number(a||0)/Number(b):null;
      baixarExcel(`metas-estagio-${mes||"dados"}.xlsx`,[{
        nome:"Metas Estágio",
        titulo:`Metas Estágio — ${mes||"todos os meses"}${est?` · ${NOME_ESTADO_SUBSEDE[est]}`:""}${unidade?` · ${unidade}`:""}`,
        colunas:[{titulo:"Unidade"},{titulo:"Estado"},{titulo:"Data do registro",tipo:"data"},{titulo:"Faturado",tipo:"moeda"},{titulo:"Meta faturamento",tipo:"moeda"},{titulo:"% faturamento",tipo:"pct"},
          {titulo:"Jovens",tipo:"inteiro"},{titulo:"Meta jovens",tipo:"inteiro"},{titulo:"% jovens",tipo:"pct"},{titulo:"Ticket médio",tipo:"moeda"}],
        linhas:rows.map(r=>[r.unidade,NOME_ESTADO_SUBSEDE[estadoDaSubsede(r.unidade)]||"",String(r.data||"").slice(0,10),r.faturado,r.meta_faturamento,pctDe(r.faturado,r.meta_faturamento),
          r.numero_jovens,r.meta_numero_jovens,pctDe(r.numero_jovens,r.meta_numero_jovens),r.ticket_medio])
      }]);
    }

    // ==================================================
    // CARTEIRA DOS CONSULTORES — public.bi_carteira_consultores
    // Atualização: mês mais recente automático, evolução histórica,
    // crescimento mensal, ranking completo de consultores e todas as subsedes.
    // ==================================================
    (() => {
      "use strict";
      const TABLE = "bi_carteira_consultores";
      let dados = [];
      let inicializado = false;
      let carregando = false;
      let graficos = {};
      // Quando vazio, nenhum CNPJ é restringido. Ao marcar, aplica-se seleção múltipla.
      const cnpjsSelecionados = new Set();
      const el = id => document.getElementById(id);
      // O plugin é carregado no HTML, mas precisa ser registrado no Chart.js para
      // que os rótulos configurados nos gráficos apareçam sem passar o mouse.
      if (window.Chart && window.ChartDataLabels && !window.__ccDataLabelsRegistered) {
        window.Chart.register(window.ChartDataLabels);
        window.__ccDataLabelsRegistered = true;
      }
      const txt = v => v == null ? "" : String(v).trim();
      const normalizarCnpj = v => txt(v).replace(/\D/g, "");
      const formatarCnpj = v => {
        const original = txt(v);
        const digitos = normalizarCnpj(v);
        if (digitos.length !== 14) return original || "—";
        return digitos.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
      };
      const moeda = v => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 2 }).format(Number(v) || 0);
      const inteiro = v => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(Number(v) || 0);
      const escape = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
      const periodoKey = v => {
        const s = txt(v);
        const m = s.match(/(\d{4})[-/](\d{1,2})/);
        if (m) return `${m[1]}-${String(Number(m[2])).padStart(2,"0")}`;
        const d = new Date(s);
        return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
      };
      const periodoLabel = p => {
        if (!p) return "Sem período";
        const [a,m] = p.split("-").map(Number);
        return new Date(a,m-1,1,12).toLocaleDateString("pt-BR",{month:"short",year:"numeric"}).replace(".","");
      };
      const ativo = r => [true,1,"1","true","t","sim","ativo"].includes(typeof r.ativo_no_mes === "string" ? r.ativo_no_mes.toLowerCase().trim() : r.ativo_no_mes);
      const valor = v => Number(v) || 0;
      // Classifica pela coluna carga_horaria; usa os campos de texto como alternativa.
      // Na planilha, os contratos de 6h aparecem como "30-18h".
      function cargaHoraria(r) {
        const t = [r.carga_horaria, r.tipo_contrato, r.aprendiz]
          .map(v => txt(v).toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, ""))
          .filter(Boolean).join(" ");

        // Reconhece o formato real da base antes das regras genéricas.
        if (/\b30\s*[-–]\s*18\s*h\b/.test(t)) return "6h";
        if (/\b20\s*[-–]\s*24\s*h\b/.test(t)) return "4h";
        if (/\b30\s*[-–]\s*36\s*h\b/.test(t)) return "6h";

        if (/\b4\s*h\b/.test(t)) return "4h";
        if (/\b6\s*h\b/.test(t)) return "6h";

        const faixa = t.match(/(\d{1,2})\s*(?:-|–|a|ate|à)\s*(\d{1,2})\s*(?:h|hora|horas)?/);
        if (faixa) {
          const a = Number(faixa[1]), b = Number(faixa[2]);
          if (a === 20 && b === 24) return "4h";
          if (a === 30 && (b === 18 || b === 36)) return "6h";
        }

        return "Não identificada";
      }
      const pct = (atual, anterior) => anterior > 0 ? ((atual-anterior)/anterior)*100 : null;

      // ------------------------------------------------------------------
      // METAS DA SUBSEDE (fonte: bi_aprendiz_historico, tipo Matriz)
      // A meta é da subsede, não individual. Cada consultor mostra quanto
      // dos jovens ativos e do faturamento dele representam da meta da subsede.
      // ------------------------------------------------------------------
      const METAS_TABELA = "bi_aprendiz_historico";
      let metasSubsede = [];      // [{ mes: "AAAA-MM", chave, subsede, mj, mf }]
      let metasErro = "";
      // A meta pertence à regional da subsede (mapa central do portal):
      // Cascavel e Foz do Iguaçu → Oeste do Paraná; Joinville e Foz do Itajaí →
      // Joinville e Itajaí; Ponta Grossa → Campos Gerais; Polos Curitiba usa a meta de Curitiba.
      const nomeRegional = v => typeof window.regionalMeta === "function" ? window.regionalMeta(v) : txt(v);
      function chaveSubsede(v) {
        return nomeRegional(v).toLocaleLowerCase("pt-BR").normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
      }
      const pctMeta = (real, meta) => meta > 0 ? (real / meta) * 100 : null;
      const pctTexto = p => p == null ? "Sem meta" : `${p.toLocaleString("pt-BR",{minimumFractionDigits:1,maximumFractionDigits:1})}%`;
      const pctClasse = p => p == null ? "cc-pct-sem" : p > 100 ? "cc-pct-ok" : p >= 90 ? "cc-pct-quase" : "cc-pct-baixo";

      async function buscarMetasSubsede() {
        const conexao = window.sb || sb;
        const linhas = [], tamanho = 1000;
        for (let inicio = 0; ; inicio += tamanho) {
          const { data, error } = await conexao.from(METAS_TABELA)
            .select("data_referencia,subsede,meta_numero_jovens,meta_faturamento")
            .eq("tipo", "Matriz")
            .range(inicio, inicio + tamanho - 1);
          if (error) throw error;
          linhas.push(...(data || []));
          if (!data || data.length < tamanho) break;
        }
        const mapa = new Map();
        linhas.forEach(r => {
          const mes = periodoKey(r.data_referencia), chave = chaveSubsede(r.subsede);
          if (!mes || !chave) return;
          const k = `${mes}|${chave}`;
          if (!mapa.has(k)) mapa.set(k, { mes, chave, subsede: nomeRegional(r.subsede), mj: 0, mf: 0 });
          const x = mapa.get(k);
          x.mj += valor(r.meta_numero_jovens);
          x.mf += valor(r.meta_faturamento);
        });
        return [...mapa.values()];
      }

      // Usa a meta do mesmo mês; se ainda não houver, a mais recente anterior.
      function metaDaSubsede(chave, periodo) {
        return metasSubsede
          .filter(m => m.chave === chave && (!periodo || m.mes <= periodo))
          .sort((a, b) => b.mes.localeCompare(a.mes))[0] || null;
      }

      function preencherCartaoMeta(prefixo, titulo, percentual, detalhe) {
        if (el(`${prefixo}-titulo`)) el(`${prefixo}-titulo`).textContent = titulo;
        const valorEl = el(`${prefixo}-pct`);
        if (valorEl) { valorEl.textContent = pctTexto(percentual); valorEl.className = pctClasse(percentual); }
        if (el(`${prefixo}-detalhe`)) el(`${prefixo}-detalhe`).textContent = detalhe;
        const barra = el(`${prefixo}-barra`);
        if (barra && typeof aplicarCorBarraMeta === "function") aplicarCorBarraMeta(barra, percentual ?? 0);
      }

      // Resumo para a página inicial: mês mais recente, todas as regionais com meta.
      function resumoInicioCarteira() {
        const periodo = [...new Set(dados.map(r => periodoKey(r.periodo_referencia)).filter(Boolean))].sort().at(-1);
        if (!periodo || typeof window.atualizarResumoInicio !== "function") return;
        const porRegional = new Map();
        dados.filter(r => periodoKey(r.periodo_referencia) === periodo).forEach(r => {
          const chave = chaveSubsede(r.subsede);
          if (!porRegional.has(chave)) porRegional.set(chave, { chave, ativos: 0 });
          if (ativo(r)) porRegional.get(chave).ativos++;
        });
        const linhas = [...porRegional.values()].map(x => ({ ...x, meta: metaDaSubsede(x.chave, periodo) })).filter(x => x.meta?.mj > 0);
        if (!linhas.length) return;
        const somaA = linhas.reduce((s, x) => s + x.ativos, 0), somaM = linhas.reduce((s, x) => s + x.meta.mj, 0);
        const p = pctMeta(somaA, somaM);
        const baixas = linhas.map(x => ({ nome: x.meta.subsede, p: pctMeta(x.ativos, x.meta.mj) }))
          .filter(x => x.p < 70).sort((a, b) => a.p - b.p);
        const hoje = new Date();
        const faltam = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).getDate() - hoje.getDate();
        window.atualizarResumoInicio("carteira", {
          cards: [{
            titulo: "Jovens ativos sobre a meta", valor: pctTexto(p),
            detalhe: `${inteiro(somaA)} de ${inteiro(somaM)} jovens · ${periodoLabel(periodo)}`,
            alvo: "#carteira-consultores-section", tom: p > 100 ? "ok" : p >= 90 ? "atencao" : "alerta"
          }],
          alertas: baixas.length ? [{
            nivel: faltam <= 10 ? "alto" : "medio", alvo: "#carteira-consultores-section",
            texto: `${baixas.length} regional(is) abaixo de 70% da meta de jovens: ` +
              baixas.slice(0, 4).map(b => `${b.nome} (${Math.round(b.p)}%)`).join(", ") +
              (faltam <= 10 ? ` · faltam ${faltam} dia(s) para fechar o mês` : "")
          }] : []
        });
      }

      // Agrupa jovens ativos e faturamento por consultor (e subsede) num mês e
      // compara com a meta da regional. Usado pela tabela, ranking, Excel e PDF.
      function calcularMetasConsultores(lista, periodoForcado) {
        // Com "Todos os períodos", considera só o mês mais recente para não somar meses.
        const periodo = periodoForcado || periodoSelecionado() ||
          [...new Set(lista.map(r => periodoKey(r.periodo_referencia)).filter(Boolean))].sort().at(-1) || "";
        const doPeriodo = periodo ? lista.filter(r => periodoKey(r.periodo_referencia) === periodo) : lista;

        const grupos = new Map();
        doPeriodo.forEach(r => {
          const consultor = txt(r.consultor) || "Sem consultor";
          const chave = chaveSubsede(r.subsede) || "sem subsede";
          const k = `${consultor}|${chave}`;
          if (!grupos.has(k)) grupos.set(k, { consultor, subsede: txt(r.subsede) || "Sem subsede", chave, ativos: 0, faturamento: 0 });
          const g = grupos.get(k);
          if (ativo(r)) g.ativos++;
          g.faturamento += valor(r.contribuicao_mensal);
        });

        const linhas = [...grupos.values()].map(g => {
          const meta = metaDaSubsede(g.chave, periodo);
          return { ...g, meta, pj: pctMeta(g.ativos, meta?.mj || 0), pf: pctMeta(g.faturamento, meta?.mf || 0) };
        }).sort((a, b) => (b.pj ?? -1) - (a.pj ?? -1) || a.consultor.localeCompare(b.consultor, "pt-BR"));

        // Totais: jovens e faturamento do filtro sobre a soma das metas das subsedes presentes.
        const metasUsadas = new Map();
        linhas.forEach(l => { if (l.meta) metasUsadas.set(l.chave, l.meta); });
        // Só entram no total as linhas que têm meta, para não inflar a porcentagem.
        const comMeta = linhas.filter(l => l.meta);
        const somaAtivos = comMeta.reduce((s, l) => s + l.ativos, 0);
        const somaFat = comMeta.reduce((s, l) => s + l.faturamento, 0);
        const somaMj = [...metasUsadas.values()].reduce((s, m) => s + m.mj, 0);
        const somaMf = [...metasUsadas.values()].reduce((s, m) => s + m.mf, 0);
        const ptj = pctMeta(somaAtivos, somaMj), ptf = pctMeta(somaFat, somaMf);
        return { periodo, linhas, metasUsadas, comMeta, somaAtivos, somaFat, somaMj, somaMf, ptj, ptf };
      }

      function renderizarMetas(lista) {
        const corpo = el("cc-metas-corpo");
        if (!corpo) return;
        const total = el("cc-metas-total"), aviso = el("cc-metas-aviso");
        const { periodo, linhas, metasUsadas, comMeta, somaAtivos, somaFat, somaMj, somaMf, ptj, ptf } = calcularMetasConsultores(lista);

        const consultorSel = el("cc-filtro-consultor")?.value || "";
        const subsedeSel = el("cc-filtro-subsede")?.value || "";
        const quem = consultorSel || (subsedeSel ? `Subsede ${subsedeSel}` : "Todas as subsedes");
        const subsedesTexto = [...metasUsadas.values()].map(m => m.subsede).join(", ");
        const mesesMeta = [...new Set([...metasUsadas.values()].map(m => m.mes))];
        const refMeta = mesesMeta.length === 1 ? periodoLabel(mesesMeta[0]) : periodoLabel(periodo);

        preencherCartaoMeta("cc-meta-jovens", `${quem} · jovens ativos sobre a meta`, ptj,
          somaMj ? `${inteiro(somaAtivos)} de ${inteiro(somaMj)} jovens · meta de ${subsedesTexto}` : "Sem meta cadastrada para estas subsedes");
        preencherCartaoMeta("cc-meta-fat", `${quem} · faturamento sobre a meta`, ptf,
          somaMf ? `${moeda(somaFat)} de ${moeda(somaMf)} · meta de ${subsedesTexto}` : "Sem meta cadastrada para estas subsedes");

        if (el("cc-metas-referencia")) {
          el("cc-metas-referencia").textContent = periodo
            ? `Contratos de ${periodoLabel(periodo)} · metas de ${refMeta} (Metas do Aprendiz, Matriz). A meta é da regional inteira, não individual.`
            : "Sem período disponível.";
        }

        const celPct = p => `<td class="${pctClasse(p)}">${pctTexto(p)}</td>`;
        corpo.innerHTML = linhas.length ? linhas.map(l => `<tr>
            <td>${escape(l.consultor)}</td><td>${escape(l.subsede)}</td><td>${escape(l.meta?.subsede || nomeRegional(l.subsede))}</td>
            <td>${inteiro(l.ativos)}</td><td>${l.meta ? inteiro(l.meta.mj) : "—"}</td>${celPct(l.pj)}
            <td>${moeda(l.faturamento)}</td><td>${l.meta ? moeda(l.meta.mf) : "—"}</td>${celPct(l.pf)}
          </tr>`).join("") : '<tr><td colspan="9">Nenhum contrato para os filtros selecionados.</td></tr>';
        if (total) {
          total.innerHTML = linhas.length ? `<tr>
            <td colspan="3"><strong>Total do filtro</strong>${comMeta.length < linhas.length ? " <small>(só subsedes com meta)</small>" : ""}</td>
            <td><strong>${inteiro(somaAtivos)}</strong></td><td><strong>${somaMj ? inteiro(somaMj) : "—"}</strong></td>${celPct(ptj).replace("<td", "<td style=\"font-weight:800\"")}
            <td><strong>${moeda(somaFat)}</strong></td><td><strong>${somaMf ? moeda(somaMf) : "—"}</strong></td>${celPct(ptf).replace("<td", "<td style=\"font-weight:800\"")}
          </tr>` : "";
        }

        if (aviso) {
          const semMeta = [...new Set(linhas.filter(l => !l.meta && l.chave !== "sem subsede").map(l => l.subsede))];
          aviso.textContent = metasErro
            ? `Não foi possível ler as metas: ${metasErro}. Para supervisores, o módulo Metas Aprendiz também precisa estar liberado.`
            : !metasSubsede.length
              ? "Nenhuma meta encontrada em bi_aprendiz_historico. Para supervisores, o módulo Metas Aprendiz também precisa estar liberado."
              : semMeta.length
                ? `Sem meta encontrada para: ${semMeta.join(", ")}. Confira se o nome da subsede é igual nas duas bases.`
                : "";
        }
      }
      // ------------------------------------------------------------------
      // RANKING DE CONSULTORES — posição no mês, comparação com o mês anterior
      // ------------------------------------------------------------------
      function mesesDisponiveis(lista) {
        return [...new Set(lista.map(r => periodoKey(r.periodo_referencia)).filter(Boolean))].sort();
      }

      // Total de cada subsede/regional no mês (TODOS os consultores, sem filtros),
      // para saber quanto % do resultado é de cada consultor.
      function totaisPorSubsede(mes) {
        const t = new Map();
        dados.forEach(r => {
          if (periodoKey(r.periodo_referencia) !== mes) return;
          const k = chaveSubsede(r.subsede) || "sem subsede";
          if (!t.has(k)) t.set(k, { ativos: 0, faturamento: 0 });
          if (ativo(r)) t.get(k).ativos++;
          t.get(k).faturamento += valor(r.contribuicao_mensal);
        });
        return t;
      }
      // Com "Todas as subsedes" o ranking é GLOBAL: cada consultor (somando as subsedes dele)
      // comparado com o total de jovens/faturamento de toda a GERAR no mês.
      const rankingGlobal = () => !el("cc-filtro-subsede")?.value;
      function comParticipacao(linhas, mes) {
        if (rankingGlobal()) {
          let ta = 0, tf = 0;
          dados.forEach(r => { if (periodoKey(r.periodo_referencia) !== mes) return; if (ativo(r)) ta++; tf += valor(r.contribuicao_mensal); });
          const porConsultor = new Map();
          linhas.forEach(l => {
            const k = normalize(l.consultor);
            const x = porConsultor.get(k) || { ...l, chave: "__global", ativos: 0, faturamento: 0, _subs: new Set() };
            x.ativos += Number(l.ativos) || 0; x.faturamento += Number(l.faturamento) || 0; x._subs.add(l.subsede);
            porConsultor.set(k, x);
          });
          return [...porConsultor.values()].map(l => ({ ...l, subsede: [...l._subs].filter(Boolean).join(", "), totalAtivos: ta, totalFat: tf, global: true,
            partJ: ta > 0 ? l.ativos / ta * 100 : null, partF: tf > 0 ? l.faturamento / tf * 100 : null }));
        }
        const t = totaisPorSubsede(mes);
        return linhas.map(l => {
          const tot = t.get(l.chave) || { ativos: 0, faturamento: 0 };
          return { ...l, totalAtivos: tot.ativos, totalFat: tot.faturamento,
            partJ: tot.ativos > 0 ? l.ativos / tot.ativos * 100 : null, partF: tot.faturamento > 0 ? l.faturamento / tot.faturamento * 100 : null };
        });
      }

      function ordenarRanking(linhas, criterio) {
        const chave = l => criterio === "faturamento" ? (l.partF ?? -1) : (l.partJ ?? -1);
        const bruto = l => criterio === "faturamento" ? l.faturamento : l.ativos;
        return [...linhas].sort((a, b) => chave(b) - chave(a) || bruto(b) - bruto(a) || a.consultor.localeCompare(b.consultor, "pt-BR"));
      }

      function calcularRanking(_lista, criterio = el("cc-ranking-criterio")?.value || "jovens") {
        const historico = filtros({ incluirPeriodo: false });
        const meses = mesesDisponiveis(historico);
        const periodo = periodoSelecionado() || meses.at(-1) || "";
        const anterior = meses.filter(m => m < periodo).at(-1) || "";
        const atual = ordenarRanking(comParticipacao(calcularMetasConsultores(historico, periodo).linhas, periodo).filter(l => l.consultor !== "Sem consultor"), criterio);
        const antes = anterior ? ordenarRanking(comParticipacao(calcularMetasConsultores(historico, anterior).linhas, anterior).filter(l => l.consultor !== "Sem consultor"), criterio) : [];
        const chaveL = l => `${l.consultor}|${l.chave}`;
        const mapaAntes = new Map(antes.map((l, i) => [chaveL(l), { ...l, posicao: i + 1 }]));
        const itens = atual.map((l, i) => {
          const a = mapaAntes.get(chaveL(l));
          const pctAtual = criterio === "faturamento" ? l.partF : l.partJ;
          const pctAntes = a ? (criterio === "faturamento" ? a.partF : a.partJ) : null;
          return {
            ...l, posicao: i + 1, posicaoAnterior: a?.posicao ?? null,
            varAtivos: a ? l.ativos - a.ativos : null,
            varFat: a ? l.faturamento - a.faturamento : null,
            varPct: a && pctAtual != null && pctAntes != null ? pctAtual - pctAntes : null,
            subiu: a ? a.posicao - (i + 1) : null
          };
        });
        const caiu = itens.filter(x => (criterio === "faturamento" ? x.varFat : x.varAtivos) < 0)
          .sort((a, b) => (criterio === "faturamento" ? a.varFat - b.varFat : a.varAtivos - b.varAtivos));
        return { periodo, anterior, itens, caiu, criterio };
      }

      function renderizarRanking() {
        const corpo = el("cc-ranking-corpo");
        if (!corpo) return;
        const { periodo, anterior, itens, caiu, criterio } = calcularRanking();
        const fat = criterio === "faturamento";
        el("cc-ranking-referencia").textContent = periodo
          ? `${periodoLabel(periodo)}${anterior ? ` comparado com ${periodoLabel(anterior)}` : " (sem mês anterior para comparar)"} · ordem por quanto % do total de ${fat ? "faturamento" : "jovens"} ${rankingGlobal() ? "de toda a GERAR (todas as subsedes)" : "da subsede"} é de cada consultor`
          : "Sem período disponível.";
        const sinal = (v, formato) => v == null ? '<small class="cc-var">—</small>'
          : `<small class="cc-var ${v > 0 ? "cc-var-sobe" : v < 0 ? "cc-var-cai" : ""}">${v > 0 ? "+" : ""}${formato(v)}</small>`;
        const movimento = x => x.posicaoAnterior == null ? '<span class="cc-mov cc-mov-novo" title="Não estava no ranking do mês anterior">novo</span>'
          : x.subiu > 0 ? `<span class="cc-mov cc-mov-sobe" title="Subiu ${x.subiu} posição(ões)">▲ ${x.subiu}</span>`
          : x.subiu < 0 ? `<span class="cc-mov cc-mov-cai" title="Caiu ${-x.subiu} posição(ões)">▼ ${-x.subiu}</span>`
          : '<span class="cc-mov" title="Mesma posição">=</span>';
        const medalha = p => p === 1 ? "🥇" : p === 2 ? "🥈" : p === 3 ? "🥉" : `${p}º`;
        const pp = v => Math.abs(v) < 0.05 ? "0 p.p." : `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} p.p.`;
        const part = v => v == null ? "—" : `${v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
        corpo.innerHTML = itens.length ? itens.map(x => {
          const caiuAgora = (fat ? x.varFat : x.varAtivos) < 0;
          return `<tr class="${caiuAgora ? "cc-ranking-caiu" : ""}">
            <td class="cc-ranking-pos">${medalha(x.posicao)}</td><td>${movimento(x)}</td>
            <td><strong>${escape(x.consultor)}</strong><small>${escape(x.subsede)}</small></td>
            <td>${inteiro(x.ativos)}${sinal(x.varAtivos, inteiro)}</td>
            <td class="cc-part"><strong>${part(x.partJ)}</strong><small>de ${inteiro(x.totalAtivos)} jovens ${x.global ? (currentProfile?.role === "admin" ? "da GERAR" : "das suas subsedes") : "da subsede"}</small>${!fat ? sinal(x.varPct, pp) : ""}</td>
            <td>${moeda(x.faturamento)}${sinal(x.varFat, moeda)}</td>
            <td class="cc-part"><strong>${part(x.partF)}</strong><small>de ${moeda(x.totalFat)}</small>${fat ? sinal(x.varPct, pp) : ""}</td>
          </tr>`;
        }).join("") : '<tr><td colspan="7">Nenhum consultor para os filtros selecionados.</td></tr>';
        const alerta = el("cc-ranking-alerta");
        if (alerta) {
          alerta.hidden = !caiu.length;
          alerta.innerHTML = caiu.length
            ? `<strong>${caiu.length} consultor(es) com queda de ${fat ? "faturamento" : "jovens ativos"} em relação ao mês anterior:</strong> ` +
              caiu.slice(0, 8).map(x => `${escape(x.consultor)} (${fat ? moeda(x.varFat) : inteiro(x.varAtivos)})`).join(", ") + (caiu.length > 8 ? "…" : "")
            : "";
        }
      }

      // ------------------------------------------------------------------
      // EVOLUÇÃO DA META MÊS A MÊS (jovens e faturamento sobre a meta)
      // ------------------------------------------------------------------
      function evolucaoMetaMensal() {
        const historico = filtros({ incluirPeriodo: false });
        return mesesDisponiveis(historico).map(mes => {
          const r = calcularMetasConsultores(historico, mes);
          return { mes, ptj: r.ptj, ptf: r.ptf, ativos: r.somaAtivos, mj: r.somaMj, fat: r.somaFat, mf: r.somaMf };
        });
      }

      function graficoEvolucaoMeta() {
        if (!window.Chart || !el("cc-grafico-meta-mensal")) return;
        const serie = evolucaoMetaMensal();
        const labels = serie.map(x => periodoLabel(x.mes));
        const arred = v => v == null ? null : Math.round(v * 10) / 10;
        grafico("cc-grafico-meta-mensal", {
          type: "line",
          data: { labels, datasets: [
            { label: "Jovens ativos sobre a meta (%)", data: serie.map(x => arred(x.ptj)), borderColor: "#245b91", backgroundColor: "#245b9122", tension: .28, pointRadius: 4, spanGaps: true },
            { label: "Faturamento sobre a meta (%)", data: serie.map(x => arred(x.ptf)), borderColor: "#16835b", backgroundColor: "#16835b22", tension: .28, pointRadius: 4, spanGaps: true },
            { label: "Meta (100%)", data: serie.map(() => 100), borderColor: "#c2413b", borderDash: [6, 5], borderWidth: 1.5, pointRadius: 0, datalabels: { display: false } }
          ] },
          options: { responsive: true, maintainAspectRatio: false, animation: false,
            plugins: { legend: { display: true, position: "bottom" },
              tooltip: { callbacks: { label: ctx => {
                if (ctx.datasetIndex === 2) return "Meta: 100%";
                const x = serie[ctx.dataIndex];
                return ctx.datasetIndex === 0
                  ? `Jovens: ${pctTexto(x.ptj)} · ${inteiro(x.ativos)} de ${inteiro(x.mj)}`
                  : `Faturamento: ${pctTexto(x.ptf)} · ${moeda(x.fat)} de ${moeda(x.mf)}`;
              } } },
              datalabels: { display: ctx => ctx.dataset.data[ctx.dataIndex] != null, align: "top", anchor: "end", color: "#34445b", font: { weight: "600", size: 10 }, formatter: v => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%` } },
            scales: { y: { beginAtZero: true, grace: "12%", ticks: { callback: v => `${v}%` } }, x: { ticks: { maxRotation: 0, autoSkip: false } } } }
        });
      }

      const pctLabel = p => p == null ? "Sem histórico para comparar" : `${p > 0 ? "+" : ""}${p.toLocaleString("pt-BR",{maximumFractionDigits:1,minimumFractionDigits:1})}% vs. mês anterior`;

      async function buscarTodos() {
        const conexao = window.sb || sb;
        if (!conexao) throw new Error("Conexão com Supabase não encontrada.");
        let campos = "id,chave_origem,periodo_referencia,empresa,cnpj,consultor,cidade,subsede,regiao,aprendiz,data_inicio,data_fim,tipo_contrato,carga_horaria,cartao_futuro,contribuicao_mensal,contribuicao_unica,contribuicao_adm_folha,ativo_no_mes,origem";
        // "identificador" (grupo da empresa) só entra se a coluna já existir no Supabase (parceiros.sql).
        const temIdentificador = await conexao.from(TABLE).select("identificador").limit(1).then(r => !r.error, () => false);
        if (temIdentificador) campos += ",identificador";
        // Algumas páginas ao mesmo tempo, ordenadas pelo "id" (rápido e estável entre as páginas).
        const todos = await lerEmParalelo(({ contar }) => conexao.from(TABLE)
          .select(campos, contar ? { count: "exact" } : undefined)
          .order("id", { ascending: true }));
        const padrao = typeof window.subsedePadrao === "function" ? window.subsedePadrao : v => v;
        return todos.map(r => ({ ...r, subsede_original: r.subsede, subsede: padrao(r.subsede) }));
      }

      function preencherSelect(id, valores, todosLabel, selecionarMaisRecente=false) {
        const select = el(id); if (!select) return;
        const anterior = select.value;
        const unicos = [...new Set(valores.map(txt).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
        select.replaceChildren(new Option(todosLabel, ""));
        unicos.forEach(v => select.add(new Option(v, v)));
        if (selecionarMaisRecente) {
          const meses = [...new Set(valores.map(periodoKey).filter(Boolean))].sort();
          const ultimo = meses.at(-1) || "";
          // O filtro guarda o valor original da coluna, mesmo se ela vier como data completa.
          const valorUltimo = unicos.filter(v=>periodoKey(v)===ultimo).sort().at(-1) || "";
          select.value = unicos.includes(anterior) && periodoKey(anterior)===ultimo ? anterior : valorUltimo;
        } else if (unicos.includes(anterior)) select.value = anterior;
      }

      function periodoSelecionado() { return periodoKey(el("cc-filtro-periodo")?.value || ""); }

      function listaCnpjsDisponiveis() {
        const mapa = new Map();
        dados.forEach(r => {
          const digitos = normalizarCnpj(r.cnpj);
          if (!digitos) return;
          if (!mapa.has(digitos)) mapa.set(digitos, { cnpj: digitos, empresas: new Set() });
          const nome = txt(r.empresa);
          if (nome) mapa.get(digitos).empresas.add(nome);
          if (txt(r.identificador)) (mapa.get(digitos).ids ||= new Set()).add(txt(r.identificador));
        });
        return [...mapa.values()].map(item => ({
          cnpj: item.cnpj,
          empresas: [...item.empresas].sort((a,b)=>a.localeCompare(b,"pt-BR")),
          rotuloEmpresa: [...item.empresas].join(" / ") || "Empresa não identificada",
          identificador: [...(item.ids || [])].join(" / ")
        })).sort((a,b)=>a.rotuloEmpresa.localeCompare(b.rotuloEmpresa,"pt-BR") || a.cnpj.localeCompare(b.cnpj));
      }

      function renderizarSeletorCnpj() {
        const lista = el("cc-cnpj-lista");
        if (!lista) return;
        const termo = (el("cc-cnpj-busca")?.value || "").toLocaleLowerCase("pt-BR").trim();
        const opcoes = listaCnpjsDisponiveis();
        const visiveis = opcoes.filter(item => {
          const texto = `${item.rotuloEmpresa} ${item.identificador} ${formatarCnpj(item.cnpj)} ${item.cnpj}`.toLocaleLowerCase("pt-BR");
          return !termo || texto.includes(termo);
        });
        const contagem = el("cc-cnpj-contagem");
        if (contagem) contagem.textContent = cnpjsSelecionados.size
          ? `${cnpjsSelecionados.size} CNPJ(s) selecionado(s)` : `Todos os ${opcoes.length} CNPJs`;
        if (!visiveis.length) {
          lista.innerHTML = '<span class="cc-cnpj-vazio">Nenhum CNPJ encontrado para essa pesquisa.</span>';
          return;
        }
        lista.innerHTML = visiveis.map(item => `
          <label class="cc-cnpj-opcao">
            <input type="checkbox" class="cc-cnpj-checkbox" value="${escape(item.cnpj)}" ${cnpjsSelecionados.has(item.cnpj) ? "checked" : ""}>
            <span class="cc-cnpj-opcao-texto">
              <strong>${escape(item.rotuloEmpresa)}</strong>
              <small>${escape(formatarCnpj(item.cnpj))}${item.identificador ? ` · ${escape(item.identificador)}` : ""}</small>
            </span>
          </label>`).join("");
        lista.querySelectorAll(".cc-cnpj-checkbox").forEach(checkbox => {
          checkbox.addEventListener("change", () => {
            const cnpj = normalizarCnpj(checkbox.value);
            if (checkbox.checked) cnpjsSelecionados.add(cnpj);
            else cnpjsSelecionados.delete(cnpj);
            renderizarSeletorCnpj();
            renderizar();
          });
        });
      }

      function classificarCartaoFuturo(value) {
        const v=txt(value).toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim();
        if(["sim","true","1","yes","com cartao futuro"].includes(v)) return "com";
        if(["nao","false","0","no","sem cartao futuro",""].includes(v)) return "sem";
        return "sem";
      }

      function filtros(opcoes = {}) {
        // Os gráficos históricos ignoram somente o filtro de período, para manter
        // todos os meses visíveis. Consultor, subsede, cidade, status, empresa e
        // CNPJs selecionados continuam sendo aplicados normalmente.
        const incluirPeriodo = opcoes.incluirPeriodo !== false;
        const periodo=periodoSelecionado();
        const consultor=el("cc-filtro-consultor")?.value || "";
        const subsede=el("cc-filtro-subsede")?.value || "";
        const cidade=el("cc-filtro-cidade")?.value || "";
        const empresa=(el("cc-filtro-empresa")?.value || "").toLocaleLowerCase("pt-BR");
        const status=el("cc-filtro-status")?.value || "";
        const cartaoFuturo=el("cc-filtro-cartao-futuro")?.value || "";
        return dados.filter(r => {
          const cnpj = normalizarCnpj(r.cnpj);
          const cartao=classificarCartaoFuturo(r.cartao_futuro);
          return (!incluirPeriodo || !periodo || periodoKey(r.periodo_referencia)===periodo) &&
            (!cartaoFuturo || cartao===cartaoFuturo) &&
            (!consultor || txt(r.consultor)===consultor) &&
            (!subsede || txt(r.subsede)===subsede) &&
            (!cidade || txt(r.cidade)===cidade) &&
            (!empresa || [r.empresa,r.identificador,r.cnpj,formatarCnpj(r.cnpj),r.aprendiz,r.consultor].some(v=>txt(v).toLocaleLowerCase("pt-BR").includes(empresa))) &&
            (!status || String(ativo(r))===status) &&
            (!cnpjsSelecionados.size || cnpjsSelecionados.has(cnpj));
        });
      }

      // O período não é lembrado: a Carteira sempre abre no mês mais recente.
      const FILTROS_CARTEIRA = ["cc-filtro-consultor","cc-filtro-subsede","cc-filtro-cidade","cc-filtro-status","cc-filtro-cartao-futuro","cc-filtro-empresa","cc-ranking-criterio"];
      let memoriaFiltros = null, filtrosRestaurados = false;
      function montarFiltros() {
        preencherSelect("cc-filtro-periodo", dados.map(r=>r.periodo_referencia), "Todos os períodos", true);
        preencherSelect("cc-filtro-consultor", dados.map(r=>r.consultor), "Todos os consultores");
        preencherSelect("cc-filtro-subsede", dados.map(r=>r.subsede), "Todas as subsedes");
        preencherSelect("cc-filtro-cidade", dados.map(r=>r.cidade), "Todas as cidades");
        if (!memoriaFiltros) memoriaFiltros = lembrarFiltros("carteira", FILTROS_CARTEIRA);
        if (!filtrosRestaurados) { filtrosRestaurados = true; memoriaFiltros.restaurar(); }
        const existentes = new Set(listaCnpjsDisponiveis().map(item=>item.cnpj));
        [...cnpjsSelecionados].forEach(cnpj=>{ if(!existentes.has(cnpj)) cnpjsSelecionados.delete(cnpj); });
        renderizarSeletorCnpj();
      }

      function agregarMensal(lista) {
        const mapa = new Map();
        lista.forEach(r=>{
          const p=periodoKey(r.periodo_referencia); if(!p) return;
          if(!mapa.has(p)) mapa.set(p,{contratos:0,ativos:0,empresas:new Set(),consultores:new Set(),faturamento:0,comCartao:0,semCartao:0});
          const x=mapa.get(p); x.contratos++; if(ativo(r))x.ativos++;
          if(txt(r.empresa))x.empresas.add(txt(r.empresa)); if(txt(r.consultor))x.consultores.add(txt(r.consultor));
          x.faturamento+=valor(r.contribuicao_mensal);
          const cf=txt(r.cartao_futuro).toLocaleLowerCase("pt-BR");
          if(["sim","true","1","yes","com cartão futuro","com cartao futuro"].includes(cf))x.comCartao++; else if(cf)x.semCartao++;
        });
        return [...mapa.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([periodo,x])=>({...x,periodo,empresas:x.empresas.size,consultores:x.consultores.size}));
      }

      function atualizarKpis(lista) {
        const ativos=lista.filter(ativo).length;
        const empresas=new Set(lista.map(r=>txt(r.empresa)).filter(Boolean)).size;
        const consultores=new Set(lista.map(r=>txt(r.consultor)).filter(Boolean)).size;
        const soma=lista.reduce((a,r)=>a+valor(r.contribuicao_mensal),0);
        if(el("cc-kpi-total")) el("cc-kpi-total").textContent=inteiro(lista.length);
        if(el("cc-kpi-ativos")) el("cc-kpi-ativos").textContent=inteiro(ativos);
        if(el("cc-kpi-empresas")) el("cc-kpi-empresas").textContent=inteiro(empresas);
        if(el("cc-kpi-consultores")) el("cc-kpi-consultores").textContent=inteiro(consultores);
        if(el("cc-kpi-mensal")) el("cc-kpi-mensal").textContent=moeda(soma);
        if(el("cc-kpi-tkm")) el("cc-kpi-tkm").textContent=moeda(lista.length ? soma / lista.length : 0);
        if(el("cc-kpi-4h")) el("cc-kpi-4h").textContent=inteiro(lista.filter(r=>cargaHoraria(r)==="4h").length);
        if(el("cc-kpi-6h")) el("cc-kpi-6h").textContent=inteiro(lista.filter(r=>cargaHoraria(r)==="6h").length);
        const historico=agregarMensal(filtros({incluirPeriodo:false})), p=periodoSelecionado() || historico.at(-1)?.periodo;
        const i=historico.findIndex(x=>x.periodo===p), atual=historico[i], anterior=historico[i-1];
        const elC=el("cc-kpi-crescimento"), elF=el("cc-kpi-faturamento-crescimento"), elA=el("cc-kpi-ativos-crescimento");
        if(elC)elC.textContent=pctLabel(pct(atual?.contratos||0,anterior?.contratos||0));
        if(elF)elF.textContent=pctLabel(pct(atual?.faturamento||0,anterior?.faturamento||0));
        if(elA)elA.textContent=pctLabel(pct(atual?.ativos||0,anterior?.ativos||0));
        if(el("cc-periodo-atual")) el("cc-periodo-atual").textContent=atual?`Referência: ${periodoLabel(atual.periodo)}`:"Sem período disponível";
      }

      function destruirGraficos(){ Object.values(graficos).forEach(g=>{try{g.destroy()}catch(_){}}); graficos={}; }
      function grafico(id, config){ const canvas=el(id); if(!canvas || !window.Chart) return; if(graficos[id]) graficos[id].destroy(); graficos[id]=new Chart(canvas,config); }
      function opcoesBarra(horizontal=true) {
        return {indexAxis:horizontal?"y":"x",responsive:true,maintainAspectRatio:false,animation:false,
          plugins:{legend:{display:false},tooltip:{callbacks:{label:ctx=>`${ctx.dataset.label||"Contratos"}: ${inteiro(ctx.raw)}`}},
            datalabels:{display:true,anchor:"end",align:"end",clamp:true,color:"#34445b",font:{weight:"600",size:10},formatter:v=>inteiro(v)}},
          layout:{padding:{top:8,right:horizontal?45:12,bottom:4,left:4}},
          scales:horizontal?{x:{beginAtZero:true,grace:"12%",ticks:{precision:0}},y:{ticks:{autoSkip:false}}}:{y:{beginAtZero:true,grace:"12%",ticks:{precision:0}},x:{ticks:{autoSkip:true,maxRotation:0}}}};
      }
      function atualizarGraficos(lista) {
        if(!window.Chart) return;
        // IMPORTANTE: usar a base filtrada sem limitar o histórico ao mês escolhido.
        // Assim, ao selecionar Elaine, por exemplo, todos os meses exibem somente
        // os contratos, aprendizes ativos e valores da carteira dela.
        const historicoFiltrado=filtros({incluirPeriodo:false});
        const mensal=agregarMensal(historicoFiltrado), labels=mensal.map(x=>periodoLabel(x.periodo));
        const cfgLinha=(datasets,formatarMoeda=false)=>({type:"line",data:{labels,datasets:datasets.map(ds=>({label:ds.label,data:mensal.map(ds.serie),borderColor:ds.cor,backgroundColor:ds.cor+"22",fill:ds.fill===true,tension:.28,pointRadius:4,pointHoverRadius:6}))},options:{responsive:true,maintainAspectRatio:false,animation:false,plugins:{legend:{display:true,position:"bottom"},tooltip:{callbacks:{label:ctx=>`${ctx.dataset.label}: ${formatarMoeda?moeda(ctx.raw):inteiro(ctx.raw)}`}},datalabels:{display:true,align:"top",anchor:"end",color:"#34445b",font:{weight:"600",size:10},formatter:v=>formatarMoeda?moeda(v):inteiro(v)}},scales:{y:{beginAtZero:true,grace:"12%"},x:{ticks:{maxRotation:0,autoSkip:false}}}}});
        grafico("cc-grafico-periodo",cfgLinha([
          {label:"Contratos",serie:x=>x.contratos,cor:"#245b91",fill:true},
          {label:"Aprendizes ativos",serie:x=>x.ativos,cor:"#16835b"}
        ]));
        grafico("cc-grafico-faturamento",cfgLinha([
          {label:"Contribuição mensal",serie:x=>x.faturamento,cor:"#16835b",fill:true}
        ],true));
        const crescimento=mensal.map((x,i)=>i===0?null:pct(x.contratos,mensal[i-1].contratos));
        grafico("cc-grafico-crescimento", {
          type: "bar",
          data: { labels, datasets: [{ label: "Crescimento de contratos (%)", data: crescimento, backgroundColor: crescimento.map(v => v == null ? "#cbd5e1" : v >= 0 ? "#16835b" : "#c2413b"), borderRadius: 5 }] },
          options: {
            responsive: true, maintainAspectRatio: false, animation: false,
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { label: ctx => ctx.raw == null ? "Sem mês anterior" : `${ctx.raw > 0 ? "+" : ""}${ctx.raw.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` } },
              datalabels: { display: true, anchor: "end", align: "end", formatter: v => v == null ? "—" : `${v > 0 ? "+" : ""}${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`, color: "#34445b", font: { weight: "600", size: 10 } }
            },
            scales: { y: { beginAtZero: false, grace: "15%", ticks: { callback: v => `${v}%` } }, x: { ticks: { maxRotation: 0, autoSkip: false } } }
          }
        });

        // Ranking de TKM: contribuição mensal somada dividida pela quantidade de contratos
        // de cada consultor dentro da lista já filtrada.
        const tkmPorConsultor = new Map();
        lista.forEach(r => {
          const nome = txt(r.consultor) || "Sem consultor";
          if (!tkmPorConsultor.has(nome)) tkmPorConsultor.set(nome, { total: 0, contratos: 0 });
          const item = tkmPorConsultor.get(nome);
          item.total += valor(r.contribuicao_mensal);
          item.contratos++;
        });
        const rankingTkm = [...tkmPorConsultor.entries()]
          .map(([nome, x]) => ({ nome, tkm: x.contratos ? x.total / x.contratos : 0, contratos: x.contratos }))
          .sort((a,b) => b.tkm-a.tkm || a.nome.localeCompare(b.nome,"pt-BR"));
        grafico("cc-grafico-tkm", {
          type: "bar",
          data: { labels: rankingTkm.map(x=>x.nome), datasets: [{ label: "TKM médio", data: rankingTkm.map(x=>x.tkm), backgroundColor: "#3678c8", borderRadius: 5 }] },
          options: {
            indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: false,
            layout: { padding: { right: 86, left: 4, top: 8, bottom: 4 } },
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { label: ctx => `TKM médio: ${moeda(ctx.raw)} · ${inteiro(rankingTkm[ctx.dataIndex]?.contratos)} contratos` } },
              datalabels: { display: true, anchor: "end", align: "end", clamp: true, color: "#34445b", font: { weight: "700", size: 11 }, formatter: v => moeda(v) }
            },
            scales: { x: { beginAtZero: true, grace: "18%", ticks: { callback: v => moeda(v) } }, y: { ticks: { autoSkip: false } } }
          }
        });
        const areaTkm = el("cc-area-ranking-tkm");
        if (areaTkm) areaTkm.style.height = `${Math.max(320, rankingTkm.length * 31)}px`;

        const faixas = ["4h", "6h", "Não identificada"];
        const contagemFaixas = faixas.map(f => lista.filter(r => cargaHoraria(r) === f).length);
        grafico("cc-grafico-carga-horaria", {
          type: "bar",
          data: { labels: ["4h (20–24h)", "6h (30–18h)", "Não identificada"], datasets: [{ label: "Contratos", data: contagemFaixas, backgroundColor: ["#16835b", "#3678c8", "#cbd5e1"], borderRadius: 5 }] },
          options: {
            ...opcoesBarra(false),
            layout: { padding: { top: 28, right: 12, bottom: 4, left: 4 } },
            plugins: {
              ...opcoesBarra(false).plugins,
              datalabels: {
                display: true,
                anchor: "end",
                align: "end",
                clamp: true,
                color: "#182538",
                font: { weight: "700", size: 12 },
                formatter: v => inteiro(v)
              },
              tooltip: { callbacks: { label: ctx => `Contratos: ${inteiro(ctx.raw)}` } }
            }
          }
        });

        // Top 5 empresas com aprendizes ativos no conjunto filtrado.
        // Como o filtro de período seleciona o mês mais recente por padrão,
        // a contagem representa os contratos ativos daquele período, sem somar
        // repetidamente o histórico de meses anteriores.
        const porEmpresaAtiva = new Map();
        lista.filter(ativo).forEach(r => {
          const nome = txt(r.empresa) || "Empresa não identificada";
          porEmpresaAtiva.set(nome, (porEmpresaAtiva.get(nome) || 0) + 1);
        });
        const topEmpresasAtivas = [...porEmpresaAtiva.entries()]
          .sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"))
          .slice(0, 5);
        renderizarRankingEmpresasAtivas(topEmpresasAtivas);

        const porConsultor={}; lista.forEach(r=>{const n=txt(r.consultor)||"Sem consultor";porConsultor[n]=(porConsultor[n]||0)+1;});
        const todosConsultores=Object.entries(porConsultor).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],"pt-BR"));
        grafico("cc-grafico-consultores-todos",{type:"bar",data:{labels:todosConsultores.map(x=>x[0]),datasets:[{label:"Contratos",data:todosConsultores.map(x=>x[1]),backgroundColor:"#3b82a0",borderRadius:4}]},options:opcoesBarra(true)});
        const porSubsede={}; lista.forEach(r=>{const n=txt(r.subsede)||"Sem subsede";porSubsede[n]=(porSubsede[n]||0)+1;});
        const todasSubsedes=Object.entries(porSubsede).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],"pt-BR"));
        grafico("cc-grafico-subsede",{type:"bar",data:{labels:todasSubsedes.map(x=>x[0]),datasets:[{label:"Contratos",data:todasSubsedes.map(x=>x[1]),backgroundColor:"#4c8b67",borderRadius:4}]},options:opcoesBarra(true)});
        const cartao=lista.reduce((a,r)=>{const v=txt(r.cartao_futuro).toLocaleLowerCase("pt-BR");if(["sim","true","1","yes","com cartão futuro","com cartao futuro"].includes(v))a.sim++;else if(v && ["não","nao","false","0","no","sem cartão futuro","sem cartao futuro"].includes(v))a.nao++;return a;},{sim:0,nao:0});
        grafico("cc-grafico-cartao",{type:"doughnut",data:{labels:["Com Cartão Futuro","Sem Cartão Futuro"],datasets:[{data:[cartao.sim,cartao.nao],backgroundColor:["#3678c8","#d7e0eb"],borderWidth:0}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{position:"bottom"},datalabels:{display:true,color:"#182538",font:{weight:"600"},formatter:v=>inteiro(v)},tooltip:{callbacks:{label:ctx=>`${ctx.label}: ${inteiro(ctx.raw)}`}}}}});
        const alturaTodos=el("cc-grafico-consultores-todos")?.parentElement; if(alturaTodos)alturaTodos.style.height=`${Math.max(320,todosConsultores.length*30)}px`;
        const alturaSubs=el("cc-grafico-subsede")?.parentElement; if(alturaSubs)alturaSubs.style.height=`${Math.max(320,todasSubsedes.length*32)}px`;
        graficos["cc-grafico-consultores-todos"]?.resize(); graficos["cc-grafico-subsede"]?.resize(); graficos["cc-grafico-tkm"]?.resize();
      }

      function renderizarRankingEmpresasAtivas(ranking) {
        const container = el("cc-ranking-empresas");
        if (!container) return;

        if (!ranking.length) {
          container.innerHTML = '<p class="cc-ranking-vazio">Nenhuma empresa com aprendizes ativos foi encontrada para os filtros selecionados.</p>';
          return;
        }

        const maximo = Math.max(...ranking.map(item => item[1]), 1);
        container.innerHTML = ranking.map(([nome, quantidade], indice) => {
          const largura = Math.max(2, (quantidade / maximo) * 100);
          const rotulo = quantidade === 1 ? "aprendiz ativo" : "aprendizes ativos";
          return `
            <div class="cc-ranking-empresa">
              <div class="cc-ranking-empresa-topo">
                <span class="cc-ranking-posicao">${indice + 1}º</span>
                <span class="cc-ranking-nome" title="${escape(nome)}">${escape(nome)}</span>
                <span class="cc-ranking-valor">${inteiro(quantidade)} ${rotulo}</span>
              </div>
              <div class="cc-ranking-trilho" role="img" aria-label="${escape(nome)}: ${inteiro(quantidade)} ${rotulo}">
                <div class="cc-ranking-barra" style="width:${largura}%"></div>
              </div>
            </div>`;
        }).join("");
      }

      function atualizarTabela(lista) {
        const corpo=el("cc-tabela-corpo"); if(!corpo) return;
        const busca=(el("cc-busca")?.value||"").toLocaleLowerCase("pt-BR");
        const filtrados=lista.filter(r=>!busca || [r.empresa,r.identificador,r.cnpj,formatarCnpj(r.cnpj),r.consultor,r.cidade,r.subsede,r.aprendiz,r.tipo_contrato,r.cartao_futuro].some(v=>txt(v).toLocaleLowerCase("pt-BR").includes(busca)));
        const pagina=Math.max(1,Number(el("cc-pagina")?.value)||1), tamanho=50, totalPaginas=Math.max(1,Math.ceil(filtrados.length/tamanho)), p=Math.min(pagina,totalPaginas);
        if(el("cc-pagina")) el("cc-pagina").value=String(p);
        const inicio=(p-1)*tamanho, paginaDados=filtrados.slice(inicio,inicio+tamanho);
        corpo.innerHTML=paginaDados.length?paginaDados.map(r=>`<tr><td>${escape(periodoLabel(periodoKey(r.periodo_referencia)))}</td><td>${escape(r.consultor||"—")}</td><td>${escape(r.subsede||"—")}</td><td>${escape(r.empresa||"—")}</td><td>${escape(r.identificador||"—")}</td><td>${escape(formatarCnpj(r.cnpj))}</td><td>${escape(r.aprendiz||"—")}</td><td>${escape(r.cidade||"—")}</td><td>${escape(r.tipo_contrato||"—")}</td><td>${classificarCartaoFuturo(r.cartao_futuro)==="com"?"Com Cartão Futuro":"Sem Cartão Futuro"}</td><td>${ativo(r)?"Ativo":"Inativo"}</td><td>${moeda(r.contribuicao_mensal)}</td></tr>`).join(""):`<tr><td colspan="12">Nenhum contrato encontrado com os filtros selecionados.</td></tr>`;
        if(el("cc-contador")) el("cc-contador").textContent=filtrados.length?`Exibindo ${inicio+1}–${Math.min(inicio+tamanho,filtrados.length)} de ${inteiro(filtrados.length)} contratos · Página ${p} de ${totalPaginas}`:"Nenhum contrato encontrado.";
        if(el("cc-anterior")) el("cc-anterior").disabled=p<=1;
        if(el("cc-proxima")) el("cc-proxima").disabled=p>=totalPaginas;
      }
      // Excel com três abas: metas por consultor, ranking e os contratos filtrados.
      // Relatório Cartão Futuro: empresas com jovens no Cartão Futuro, uma aba por subsede.
      // Usa o período escolhido no filtro (ou o mais recente) e o filtro de subsede, só contratos ativos.
      function exportarCartaoFuturo() {
        const subF=el("cc-filtro-subsede")?.value||"";
        const base=dados.filter(r=>!subF || chaveSubsede(r.subsede)===chaveSubsede(subF));
        const periodo=periodoSelecionado() || [...new Set(base.map(r=>periodoKey(r.periodo_referencia)).filter(Boolean))].sort().at(-1);
        if(!periodo){ alert("Ainda não há dados da Carteira para gerar o relatório."); return; }
        const doMes=base.filter(r=>periodoKey(r.periodo_referencia)===periodo && ativo(r));
        const so=v=>String(v||"").replace(/\D/g,"");
        const grupos=new Map();
        doMes.forEach(r=>{
          const sub=txt(r.subsede)||"Sem subsede", k=`${sub}|${so(r.cnpj)||txt(r.empresa)}`;
          if(!grupos.has(k)) grupos.set(k,{sub,empresa:txt(r.empresa),cnpj:r.cnpj,cidades:new Set(),consultores:new Set(),cf:0,total:0,contrib:0});
          const g=grupos.get(k); g.total++;
          if(classificarCartaoFuturo(r.cartao_futuro)==="com"){ g.cf++; g.contrib+=Number(r.contribuicao_mensal)||0; if(r.cidade) g.cidades.add(txt(r.cidade)); if(r.consultor) g.consultores.add(txt(r.consultor).replace(/\.$/,"")); }
        });
        const empresas=[...grupos.values()].filter(g=>g.cf>0);
        if(!empresas.length){ alert(`Nenhuma empresa com jovem no Cartão Futuro em ${periodoLabel(periodo)}${subF?` (${subF})`:""}.`); return; }
        const subs=[...new Set(empresas.map(g=>g.sub))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
        const rot=periodoLabel(periodo);
        const resumo=subs.map(s=>{ const l=empresas.filter(g=>g.sub===s); const cf=l.reduce((a,g)=>a+g.cf,0), t=l.reduce((a,g)=>a+g.total,0);
          return [s,l.length,cf,t,t?cf/t:null,l.reduce((a,g)=>a+g.contrib,0)]; });
        const tot=resumo.reduce((a,r)=>[a[0],a[1]+r[1],a[2]+r[2],a[3]+r[3],null,a[5]+r[5]],["TOTAL",0,0,0,null,0]); tot[4]=tot[3]?tot[2]/tot[3]:null;
        const abas=[{ nome:"Resumo", titulo:`Cartão Futuro — empresas e jovens por subsede · ${rot} (contratos ativos)`,
          colunas:[{titulo:"Subsede"},{titulo:"Empresas (CNPJs)",tipo:"inteiro"},{titulo:"Jovens com Cartão Futuro",tipo:"inteiro"},{titulo:"Jovens ativos nessas empresas",tipo:"inteiro"},{titulo:"% com Cartão Futuro",tipo:"pct"},{titulo:"Contribuição mensal (Cartão Futuro)",tipo:"moeda"}],
          linhas:[...resumo,tot] }];
        subs.forEach(s=>{
          const l=empresas.filter(g=>g.sub===s).sort((a,b)=>b.cf-a.cf || a.empresa.localeCompare(b.empresa,"pt-BR"));
          const cf=l.reduce((a,g)=>a+g.cf,0), t=l.reduce((a,g)=>a+g.total,0);
          abas.push({ nome:s, titulo:`Empresas com jovens no Cartão Futuro — ${s} · ${rot}`,
            colunas:[{titulo:"Empresa"},{titulo:"CNPJ"},{titulo:"Cidade"},{titulo:"Consultor"},{titulo:"Jovens com Cartão Futuro",tipo:"inteiro"},{titulo:"Jovens ativos na empresa",tipo:"inteiro"},{titulo:"% com Cartão Futuro",tipo:"pct"},{titulo:"Contribuição mensal (Cartão Futuro)",tipo:"moeda"}],
            linhas:[...l.map(g=>[g.empresa,formatarCnpj(g.cnpj),[...g.cidades].join(", "),[...g.consultores].join(", "),g.cf,g.total,g.total?g.cf/g.total:null,g.contrib]),
              [`TOTAL (${l.length} CNPJs)`,"","","",cf,t,t?cf/t:null,l.reduce((a,g)=>a+g.contrib,0)]] });
        });
        baixarExcel(`cartao-futuro-por-subsede-${periodo}${subF?"-"+subF:""}.xlsx`,abas);
      }
      function exportarExcel() {
        const lista=filtros();
        const r=calcularMetasConsultores(lista);
        const filtro=[el("cc-filtro-consultor")?.value, el("cc-filtro-subsede")?.value, el("cc-filtro-cidade")?.value].filter(Boolean).join(" · ") || "Todos";
        const rotuloPeriodo=r.periodo?periodoLabel(r.periodo):"todos os períodos";
        const fr=p=>p==null?null:p/100;
        const rank=calcularRanking(lista);
        baixarExcel(`carteira-consultores-${r.periodo||dataArquivo()}.xlsx`,[
          { nome:"Metas por consultor", titulo:`Carteira dos Consultores — ${rotuloPeriodo} · ${filtro}`,
            colunas:[{titulo:"Consultor"},{titulo:"Subsede"},{titulo:"Meta usada (regional)"},{titulo:"Jovens ativos",tipo:"inteiro"},{titulo:"Meta de jovens",tipo:"inteiro"},{titulo:"% da meta (jovens)",tipo:"pct"},
              {titulo:"Faturamento",tipo:"moeda"},{titulo:"Meta de faturamento",tipo:"moeda"},{titulo:"% da meta (faturamento)",tipo:"pct"}],
            linhas:[...r.linhas.map(l=>[l.consultor,l.subsede,l.meta?.subsede||nomeRegional(l.subsede),l.ativos,l.meta?.mj??null,fr(l.pj),l.faturamento,l.meta?.mf??null,fr(l.pf)]),
              ["Total do filtro","","",r.somaAtivos,r.somaMj||null,fr(r.ptj),r.somaFat,r.somaMf||null,fr(r.ptf)]] },
          { nome:"Ranking", titulo:`Ranking de consultores — ${rotuloPeriodo}${rank.anterior?` comparado com ${periodoLabel(rank.anterior)}`:""} · ordem pelo % do total de ${rank.criterio==="faturamento"?"faturamento":"jovens"} ${rankingGlobal()?"de toda a GERAR":"da subsede"}`,
            colunas:[{titulo:"Posição",tipo:"inteiro"},{titulo:"Consultor"},{titulo:"Subsede"},{titulo:"Jovens ativos",tipo:"inteiro"},{titulo:"Variação de jovens no mês",tipo:"inteiro"},
              {titulo:rankingGlobal()?"% do total de jovens da GERAR":"% do total de jovens da subsede",tipo:"pct"},{titulo:rankingGlobal()?"Total de jovens da GERAR":"Total de jovens da subsede",tipo:"inteiro"},{titulo:"Faturamento",tipo:"moeda"},{titulo:"Variação de faturamento no mês",tipo:"moeda"},
              {titulo:"% do faturamento da subsede",tipo:"pct"},{titulo:"Faturamento total da subsede",tipo:"moeda"},{titulo:"Posição no mês anterior",tipo:"inteiro"}],
            linhas:rank.itens.map(x=>[x.posicao,x.consultor,x.subsede,x.ativos,x.varAtivos,fr(x.partJ),x.totalAtivos,x.faturamento,x.varFat,fr(x.partF),x.totalFat,x.posicaoAnterior]) },
          { nome:"Contratos", titulo:`Contratos — ${inteiro(lista.length)} registro(s)`,
            colunas:[{titulo:"Período"},{titulo:"Consultor"},{titulo:"Subsede"},{titulo:"Empresa"},{titulo:"Identificador (grupo)"},{titulo:"CNPJ"},{titulo:"Aprendiz"},{titulo:"Cidade"},{titulo:"Tipo de contrato"},{titulo:"Cartão Futuro"},{titulo:"Situação"},{titulo:"Contribuição mensal",tipo:"moeda"}],
            linhas:lista.map(x=>[periodoKey(x.periodo_referencia),x.consultor,x.subsede,x.empresa,x.identificador||"",formatarCnpj(x.cnpj),x.aprendiz,x.cidade,x.tipo_contrato,classificarCartaoFuturo(x.cartao_futuro)==="com"?"Com Cartão Futuro":"Sem Cartão Futuro",ativo(x)?"Ativo":"Inativo",x.contribuicao_mensal]) }
        ]);
      }
      // Ranking de vendedores: barras deitadas com os consultores que mais contrataram (ou com mais jovens/faturamento) no mês.
      let graficoVendedores = null;
      let ultimoRankVend = null;
      function renderizarRankVendedores() {
        const caixa = el("cc-vend-grafico") || el("cc-vend-canvas")?.parentElement;
        if (!caixa) return;
        const criterio = el("cc-vend-criterio")?.value || "contratacoes", qtd = Number(el("cc-vend-qtd")?.value) || 15;
        const subF = el("cc-filtro-subsede")?.value || "";
        const base = dados.filter(r => !subF || chaveSubsede(r.subsede) === chaveSubsede(subF));
        const meses = [...new Set(base.map(r => periodoKey(r.periodo_referencia)).filter(Boolean))].sort();
        const periodo = periodoSelecionado() || meses.at(-1) || "", anterior = meses[meses.indexOf(periodo) - 1];
        const limpar = n => String(n || "").trim().replace(/[.\s]+$/, "");
        const medir = mes => {
          const g = new Map();
          base.forEach(r => {
            if (periodoKey(r.periodo_referencia) !== mes) return;
            const nome = limpar(txt(r.consultor)) || "Sem consultor", k = normalize(nome);
            if (!g.has(k)) g.set(k, { nome, subs: new Map(), contratacoes: 0, ativos: 0, faturamento: 0 });
            const x = g.get(k), sub = txt(r.subsede) || "Sem subsede";
            x.subs.set(sub, (x.subs.get(sub) || 0) + 1);
            if (ativo(r)) x.ativos++;
            x.faturamento += valor(r.contribuicao_mensal);
            if (periodoKey(r.data_inicio) === mes) x.contratacoes++;
          });
          return g;
        };
        const atual = medir(periodo), antes = anterior ? medir(anterior) : new Map();
        const itens = [...atual.entries()].map(([k, x]) => ({ ...x, k, v: x[criterio], antes: antes.get(k)?.[criterio] ?? null }))
          .filter(x => x.v > 0).sort((a, b) => b.v - a.v || a.nome.localeCompare(b.nome, "pt-BR"));
        const top = itens.slice(0, qtd), total = itens.reduce((t, x) => t + x.v, 0), maior = top[0]?.v || 1;
        const moedaC = v => v >= 1e6 ? `R$ ${(v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi` : `R$ ${(v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
        const fmtV = v => criterio === "faturamento" ? moedaC(v) : inteiro(v);
        const nomeCrit = { contratacoes: "contratações", ativos: "jovens ativos", faturamento: "faturamento" }[criterio];
        el("cc-vend-referencia").textContent = periodo
          ? `${periodoLabel(periodo)} · ${nomeCrit} por consultor · ${subF || "todas as subsedes"} · ${itens.length} consultor(es), total ${fmtV(total)}`
          : "Sem período disponível.";
        const esc = v => String(v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
        const pct = v => total > 0 ? `${(v / total * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "";
        ultimoRankVend = { top, total, fmtV, pct, nomeCrit, ref: el("cc-vend-referencia").textContent, criterio };
        caixa.innerHTML = top.length ? `<ol class="cc-vend-lista">${top.map((x, i) => {
          const subs = [...x.subs.entries()].sort((a, b) => b[1] - a[1]), principal = subs[0]?.[0] || "";
          const d = x.antes == null ? null : x.v - x.antes;
          const mov = d == null ? `<span class="cc-vend-mov novo">novo</span>` : d === 0 ? `<span class="cc-vend-mov igual">= mês anterior</span>`
            : `<span class="cc-vend-mov ${d > 0 ? "sobe" : "cai"}">${d > 0 ? "▲" : "▼"} ${fmtV(Math.abs(d))}</span>`;
          const pos = i < 3 ? `<span class="rank-ating-medalha m${i + 1}">${i + 1}º</span>` : `<span class="cc-vend-pos">${i + 1}º</span>`;
          return `<li class="cc-vend-item ${i < 3 ? `topo m${i + 1}` : ""}" title="${esc(`${x.nome}\nJovens ativos: ${inteiro(x.ativos)} · Contratações: ${inteiro(x.contratacoes)}\nMês anterior: ${x.antes == null ? "sem dados" : fmtV(x.antes)}\nSubsedes: ${subs.map(s => s[0]).join(", ")}`)}">
            <div class="cc-vend-esq">${pos}</div>
            <div class="cc-vend-nome"><strong>${esc(x.nome)}</strong>
              <small>${esc(principal)}${subs.length > 1 ? ` <span class="cc-vend-mais">+${subs.length - 1} subsede${subs.length > 2 ? "s" : ""}</span>` : ""}</small></div>
            <div class="cc-vend-trilho"><i style="width:${Math.max(2, x.v / maior * 100)}%"></i></div>
            <div class="cc-vend-num"><strong>${fmtV(x.v)}</strong><small>${pct(x.v)} do total</small></div>
            <div class="cc-vend-dif">${mov}</div>
          </li>`; }).join("")}</ol>` : `<p class="muted">Sem dados para o período e filtros escolhidos.</p>`;
      }
      ["cc-vend-criterio", "cc-vend-qtd"].forEach(id => el(id)?.addEventListener("change", renderizarRankVendedores));
      // Baixar o ranking: desenha a imagem num canvas próprio (sem bibliotecas) e baixa como PNG,
      // ou abre uma página pronta para "Salvar como PDF".
      // formato "slide": 1920×1080 (16:9), em 2 colunas quando passa de 12 vendedores — encaixa inteiro no slide do Canva/PowerPoint.
      function imagemRankVendedores(formato = "vertical") {
        const R = ultimoRankVend;
        if (!R || !R.top.length) { alert("Não há dados no ranking para baixar."); return null; }
        const slide = formato === "slide", n = R.top.length;
        const cols = slide && n > 12 ? 2 : 1, porCol = Math.ceil(n / cols);
        const W = slide ? 1920 : 1200, PAD = slide ? 48 : 36, TOPO = slide ? 92 : 130, RODAPE = slide ? 44 : 60, GAP = 36;
        const H = slide ? 1080 : TOPO + n * 58 + RODAPE;
        const LINHA = slide ? Math.min(cols === 1 ? 84 : 92, (H - TOPO - RODAPE) / porCol) : 58;
        const k = LINHA / 58, esc = 2; // k = escala das letras conforme a altura da linha
        const cv = document.createElement("canvas"); cv.width = W * esc; cv.height = H * esc;
        const c = cv.getContext("2d"); c.scale(esc, esc);
        const F = (peso, tam) => `${peso} ${Math.round(tam * (slide ? Math.min(1.35, Math.max(1, k)) : 1) * 10) / 10}px Manrope, "Segoe UI", Arial, sans-serif`;
        const ret = (x, y, w, h, r) => { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); };
        const corte = (t, max) => { t = String(t); if (c.measureText(t).width <= max) return t; while (t.length > 1 && c.measureText(t + "…").width > max) t = t.slice(0, -1); return t + "…"; };
        c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H);
        c.textBaseline = "middle";
        if (slide) {
          c.font = F(700, 17); c.fillStyle = "#5b6b80"; c.fillText(corte(R.ref, W - PAD * 2), PAD, 46);
        } else {
          c.fillStyle = "#17365d"; c.fillRect(PAD, 34, 5, 30);
          c.font = F(800, 26); c.fillText("Ranking de vendedores", PAD + 16, 50);
          c.font = F(500, 14); c.fillStyle = "#6b7a8f"; c.fillText(corte(R.ref, W - PAD * 2), PAD, 88);
        }
        const ouro = ["#d89b16", "#8f9cab", "#b56b3a"], claro = ["#f3d27a", "#d5dce4", "#e9b996"], maior = R.top[0].v || 1;
        const colW = (W - PAD * 2 - GAP * (cols - 1)) / cols;
        const e = slide ? Math.min(1.35, Math.max(1, k)) : 1;
        R.top.forEach((x, i) => {
          const col = Math.floor(i / porCol), lin = i % porCol;
          const x0 = PAD + col * (colW + GAP), y = TOPO + lin * LINHA, h = LINHA - 8 * e, cy = y + h / 2;
          // colunas internas proporcionais à largura do cartão
          const xPos = x0 + 32 * e, xNome = x0 + 64 * e, wNome = colW * (cols === 2 ? .30 : .27);
          const xNum = x0 + colW - 118 * e - (cols === 2 ? 4 : 30), xBarra = xNome + wNome + 10, wBarra = Math.max(60, xNum - 110 * e - xBarra);
          ret(x0, y, colW, h, 12); c.fillStyle = i < 3 ? "#fffaf0" : "#ffffff"; c.fill();
          c.strokeStyle = i < 3 ? "#f1e2c2" : "#e6ebf2"; c.lineWidth = 1; c.stroke();
          c.textAlign = "center";
          if (i < 3) { c.beginPath(); c.arc(xPos, cy, 16 * e, 0, Math.PI * 2); c.fillStyle = ouro[i]; c.fill(); c.fillStyle = "#fff"; c.font = F(900, 13); }
          else { c.fillStyle = "#17365d"; c.font = F(800, 16); }
          c.fillText(`${i + 1}º`, xPos, cy + 1);
          c.textAlign = "left";
          const subs = [...x.subs.entries()].sort((a, b) => b[1] - a[1]);
          c.fillStyle = "#17365d"; c.font = F(800, 15); c.fillText(corte(x.nome, wNome), xNome, cy - 9 * e);
          c.fillStyle = "#6b7a8f"; c.font = F(500, 12);
          c.fillText(corte((subs[0]?.[0] || "") + (subs.length > 1 ? `  +${subs.length - 1} subsede${subs.length > 2 ? "s" : ""}` : ""), wNome), xNome, cy + 10 * e);
          const hb = 14 * e;
          ret(xBarra, cy - hb / 2, wBarra, hb, hb / 2); c.fillStyle = "#eef2f8"; c.fill();
          const g = c.createLinearGradient(xBarra, 0, xBarra + wBarra, 0);
          g.addColorStop(0, i < 3 ? claro[i] : "#7fa6dc"); g.addColorStop(1, i < 3 ? ouro[i] : "#245b91");
          ret(xBarra, cy - hb / 2, Math.max(hb, x.v / maior * wBarra), hb, hb / 2); c.fillStyle = g; c.fill();
          c.textAlign = "right"; c.fillStyle = "#17365d"; c.font = F(900, 18); c.fillText(R.fmtV(x.v), xNum, cy - 8 * e);
          c.fillStyle = "#8a97a8"; c.font = F(500, 11.5); c.fillText(`${R.pct(x.v)} do total`, xNum, cy + 11 * e);
          const d = x.antes == null ? null : x.v - x.antes;
          const txt = d == null ? "novo" : d === 0 ? "=" : `${d > 0 ? "▲" : "▼"} ${R.fmtV(Math.abs(d))}`;
          const [fundo, cor] = d == null ? ["#e8f0fe", "#245b91"] : d === 0 ? ["#eef2f8", "#6b7a8f"] : d > 0 ? ["#e3f5ec", "#16835b"] : ["#fbe7e5", "#b42318"];
          c.font = F(800, 12); const wc = c.measureText(txt).width + 20 * e, hc = 24 * e, xDir = x0 + colW - 12 * e;
          ret(xDir - wc, cy - hc / 2, wc, hc, hc / 2); c.fillStyle = fundo; c.fill();
          c.fillStyle = cor; c.textAlign = "center"; c.fillText(txt, xDir - wc / 2, cy + 1);
          c.textAlign = "left";
        });
        c.fillStyle = "#8a97a8"; c.font = F(500, 12);
        c.fillText(`À direita: diferença para o mês anterior · Portal BI GERAR · gerado em ${new Date().toLocaleString("pt-BR")}`, PAD, H - RODAPE / 2 - 4);
        return cv;
      }
      function nomeArquivoRank() {
        const R = ultimoRankVend; return `Ranking de vendedores - ${R.nomeCrit} - ${(R.ref.split(" · ")[0] || "").replace(/[^\p{L}\d ]/gu, "")}`.trim();
      }
      const baixarPng = formato => {
        const cv = imagemRankVendedores(formato); if (!cv) return;
        const a = document.createElement("a"); a.download = nomeArquivoRank() + (formato === "slide" ? " - slide" : "") + ".png"; a.href = cv.toDataURL("image/png");
        document.body.appendChild(a); a.click(); a.remove();
      };
      el("cc-vend-png")?.addEventListener("click", () => baixarPng("vertical"));
      el("cc-vend-slide")?.addEventListener("click", () => baixarPng("slide"));
      el("cc-vend-pdf")?.addEventListener("click", () => {
        const cv = imagemRankVendedores(); if (!cv) return;
        const w = window.open("", "_blank");
        if (!w) { alert("O navegador bloqueou a janela. Libere os pop-ups do portal e tente de novo."); return; }
        w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${nomeArquivoRank()}</title>
          <style>@page{size:A4 portrait;margin:10mm}html,body{margin:0;background:#fff}img{width:100%;display:block}
          .dica{font:14px Arial,sans-serif;color:#17365d;background:#e8f0fe;padding:10px 14px;margin:0 0 10px;border-radius:8px}@media print{.dica{display:none}}</style></head>
          <body><p class="dica">Na janela de impressão, escolha <b>Salvar como PDF</b> em “Destino”.</p><img src="${cv.toDataURL("image/png")}" alt="Ranking de vendedores"></body></html>`);
        w.document.close();
        const img = w.document.querySelector("img");
        const imprimir = () => setTimeout(() => { w.focus(); w.print(); }, 200);
        if (img.complete) imprimir(); else img.onload = imprimir;
      });

      function renderizar() { const lista=filtros(); atualizarKpis(lista); renderizarMetas(lista); renderizarRanking(); renderizarRankVendedores(); atualizarGraficos(lista); graficoEvolucaoMeta(); if(el("cc-pagina"))el("cc-pagina").value="1"; atualizarTabela(lista); }
      function mensagem(texto,tipo="info"){const m=el("cc-mensagem");if(m){m.textContent=texto;m.dataset.tipo=tipo;}}
      async function carregar() {
        if(carregando) return; carregando=true; const botao=el("cc-atualizar"); if(botao)botao.disabled=true; mensagem("Carregando contratos do Supabase…");
        try {
          metasErro = "";
          const [novos, metasLidas] = await Promise.all([
            buscarTodos(),
            buscarMetasSubsede().catch(e => { console.warn("Metas da subsede:", e); metasErro = e.message || "erro desconhecido"; return []; })
          ]);
          dados=novos; metasSubsede=metasLidas; montarFiltros(); renderizar(); resumoInicioCarteira(); window.mostrarUltimaAtualizacao?.().catch(()=>{}); mensagem(`${inteiro(dados.length)} contratos carregados. Mês mais recente selecionado automaticamente; os gráficos históricos mostram todos os períodos disponíveis.`,"success"); }
        catch(e){ console.error("Carteira dos Consultores:",e); mensagem("Não foi possível carregar a Carteira dos Consultores: "+(e.message||"erro desconhecido")+". Confira as permissões SELECT da tabela bi_carteira_consultores no Supabase.","error"); }
        finally{carregando=false;if(botao)botao.disabled=false;}
      }
      function configurarEventos(){
        ["cc-filtro-periodo","cc-filtro-consultor","cc-filtro-subsede","cc-filtro-cidade","cc-filtro-status","cc-filtro-cartao-futuro"].forEach(id=>el(id)?.addEventListener("change",renderizar));
        el("cc-filtro-empresa")?.addEventListener("input",renderizar);
        el("cc-cnpj-busca")?.addEventListener("input",renderizarSeletorCnpj);
        el("cc-cnpj-marcar-visiveis")?.addEventListener("click",()=>{
          const termo=(el("cc-cnpj-busca")?.value||"").toLocaleLowerCase("pt-BR").trim();
          listaCnpjsDisponiveis().filter(item=>{
            const texto=`${item.rotuloEmpresa} ${formatarCnpj(item.cnpj)} ${item.cnpj}`.toLocaleLowerCase("pt-BR");
            return !termo||texto.includes(termo);
          }).forEach(item=>cnpjsSelecionados.add(item.cnpj));
          renderizarSeletorCnpj(); renderizar();
        });
        el("cc-cnpj-limpar")?.addEventListener("click",()=>{
          cnpjsSelecionados.clear(); renderizarSeletorCnpj(); renderizar();
        });
        el("cc-busca")?.addEventListener("input",()=>{if(el("cc-pagina"))el("cc-pagina").value="1";atualizarTabela(filtros());});
        el("cc-atualizar")?.addEventListener("click",carregar);
        el("cc-limpar")?.addEventListener("click",()=>{
          ["cc-filtro-consultor","cc-filtro-subsede","cc-filtro-cidade","cc-filtro-status","cc-filtro-cartao-futuro","cc-filtro-empresa","cc-busca","cc-cnpj-busca"].forEach(id=>{if(el(id))el(id).value="";});
          cnpjsSelecionados.clear();
          memoriaFiltros?.limpar();
          const sel=el("cc-filtro-periodo");
          if(sel){const vals=[...sel.options].map(o=>o.value).filter(Boolean);sel.value=vals.sort((a,b)=>periodoKey(a).localeCompare(periodoKey(b))).at(-1)||"";}
          renderizarSeletorCnpj(); renderizar();
        });
        el("cc-anterior")?.addEventListener("click",()=>{if(el("cc-pagina"))el("cc-pagina").value=String(Math.max(1,Number(el("cc-pagina").value)-1));atualizarTabela(filtros());});
        el("cc-proxima")?.addEventListener("click",()=>{if(el("cc-pagina"))el("cc-pagina").value=String((Number(el("cc-pagina").value)||1)+1);atualizarTabela(filtros());});
        el("cc-exportar")?.addEventListener("click",exportarExcel);
        el("cc-exportar-cf")?.addEventListener("click",exportarCartaoFuturo);
        el("cc-metas-exportar")?.addEventListener("click",exportarExcel);
        el("cc-ranking-exportar")?.addEventListener("click",exportarExcel);
        el("cc-ranking-criterio")?.addEventListener("change",renderizarRanking);
      }
      // Chamado pelo portal somente quando o usuário tem acesso ao módulo.
      // A visibilidade da seção é decidida em aplicarAcessoVagasAprendiz().
      // Nomes de consultor da Carteira (usado no cadastro de acesso dos consultores).
      window.dadosCarteira = () => dados;
      window.nomesCarteira = () => [...new Set(dados.map(r => txt(r.consultor)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
      window.inicializarCarteiraConsultores=function(){
        if(!(window.sb||sb))return;
        if(!inicializado){configurarEventos();inicializado=true;carregar();}
      };
    })();

    // ==================================================
    // ÁREA DO CONSULTOR — "Meus resultados"
    // O consultor vê só os números dele (o banco garante isso: consultores.sql).
    // O admin pode abrir a mesma tela "como" qualquer consultor, para conferir.
    // ==================================================
    (() => {
      const el = id => document.getElementById(id);
      const txt = v => v == null ? "" : String(v).trim();
      // Sem acento, sem pontuação ("Elaine Domiciano." = "Elaine Domiciano").
      const chave = v => normalize(v).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
      const inteiro = v => Number(v || 0).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
      const moeda = v => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(v) || 0);
      const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      const periodoKey = v => {
        const m = txt(v).match(/(\d{4})[-/](\d{1,2})/);
        if (m) return `${m[1]}-${String(Number(m[2])).padStart(2, "0")}`;
        const d = new Date(txt(v));
        return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      };
      const periodoLabel = p => {
        if (!p) return "—";
        const [a, m] = p.split("-").map(Number);
        return new Date(a, m - 1, 1, 12).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
      };
      const ativo = r => [true, 1, "1", "true", "t", "sim", "ativo"].includes(typeof r.ativo_no_mes === "string" ? r.ativo_no_mes.toLowerCase().trim() : r.ativo_no_mes);
      const pctMeta = (real, meta) => meta > 0 ? (real / meta) * 100 : null;
      const pctTexto = p => p == null ? "Sem meta" : `${p.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
      const pctClasse = p => p == null ? "" : p > 100 ? "mr-ok" : p >= 90 ? "mr-quase" : "mr-baixo";
      const variacao = (v, formato) => v == null ? "Sem mês anterior para comparar"
        : v === 0 ? "Igual ao mês anterior" : `${v > 0 ? "+" : ""}${formato(v)} vs mês anterior`;
      const classeVar = v => v == null || v === 0 ? "" : v > 0 ? "mr-sobe" : "mr-cai";

      let iniciado = false, carregando = false, grafico = null;
      let perfil = null;            // { nome, outros_nomes, subsede }
      let contratos = [], metas = [], posicao = null, subs = [], vagas = [], totais = [], atividades = [], reunioes = [], agendaStatus = null, resumoMensal = [], resumoTotais = [];
      let filtroReu = "todas";
      const ANDAMENTO_ABERTO = ["Agendada", "Realizada", "Proposta enviada", "Em negociação"];
      // Quem pode anotar: o próprio consultor, ou o admin na prévia de um consultor que tem login ligado.
      const podeAnotar = () => ehConsultor() || (ehAdmin() && Boolean(perfil?.user_id));
      const unidadeSel = () => el("mr-unidade")?.value || "";
      const segundaFeira = (d = new Date()) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
      const dataBR = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString("pt-BR") : "—";

      const ehAdmin = () => currentProfile?.role === "admin";
      const nomes = () => perfil ? [perfil.nome, ...(perfil.outros_nomes || [])].map(chave).filter(Boolean) : [];

      function mensagem(texto, tipo = "info") {
        const m = el("mr-mensagem");
        if (!m) return;
        m.textContent = texto;
        m.dataset.tipo = tipo;
        m.hidden = !texto;
      }

      async function lerTudo(consulta) {
        const todos = [];
        for (let inicio = 0; ; inicio += 1000) {
          const { data, error } = await consulta().range(inicio, inicio + 999);
          if (error) throw error;
          todos.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        return todos;
      }

      async function configurar() {
        const section = el("meus-resultados-section"), nav = el("meus-resultados-nav-link");
        if (!section || !nav) return;
        const permitido = ehConsultor() || ehAdmin();
        section.hidden = !permitido;
        nav.hidden = !permitido;
        if (!permitido) return;
        if (el("meus-resultados-nav-texto")) el("meus-resultados-nav-texto").textContent = ehAdmin() ? "Área do consultor (prévia)" : "Meus resultados";
        if (ehConsultor()) {
          // Para o consultor, "Meus resultados" vem logo depois da Visão geral.
          const primeiro = document.querySelector('.nav-link[href="#inicio"]');
          if (primeiro && primeiro.nextElementSibling !== nav) primeiro.after(nav);
        }
        if (iniciado) return;
        iniciado = true;
        el("mr-atualizar")?.addEventListener("click", carregar);
        el("mr-mes")?.addEventListener("change", renderizar);
        el("mr-unidade")?.addEventListener("change", renderizar);
        el("mr-ativ-semana")?.addEventListener("change", preencherSemana);
        el("mr-ativ-salvar")?.addEventListener("click", salvarSemana);
        el("mr-reu-salvar")?.addEventListener("click", salvarReuniao);
        el("mr-reu-nova")?.addEventListener("click", () => limparReuniao());
        el("mr-reu-corpo")?.addEventListener("click", e => {
          const tr = e.target.closest("tr[data-reu-id]");
          if (!tr || !podeAnotar() || e.target.tagName === "SELECT") return;
          editarReuniao(Number(tr.dataset.reuId));
        });
        el("mr-reu-corpo")?.addEventListener("change", async e => {
          const id = e.target.dataset?.reuAndamento;
          if (!id) return;
          const { error } = await sb.from("consultor_reunioes").update({ andamento: e.target.value }).eq("id", Number(id));
          if (error) { msgReu(`Não foi possível mudar o andamento: ${friendlyError(error)}`, "error"); return; }
          const r = reunioes.find(x => x.id === Number(id)); if (r) r.andamento = e.target.value;
          msgReu("Andamento atualizado.", "success");
          renderizarReunioes(); renderizarAtividades();
        });
        document.querySelectorAll("[data-reu-filtro]").forEach(b => b.addEventListener("click", () => {
          filtroReu = b.dataset.reuFiltro;
          document.querySelectorAll("[data-reu-filtro]").forEach(x => x.classList.toggle("ativo", x === b));
          renderizarReunioes();
        }));
        el("mr-pdf")?.addEventListener("click", baixarPdf);
        el("mr-exportar")?.addEventListener("click", exportar);
        el("mr-ver-como")?.addEventListener("focus", () => { if (el("mr-ver-como").options.length <= 1) preencherVerComo(); });
        el("mr-ver-como")?.addEventListener("change", async e => {
          const [nome, subsede, outros, userId] = (e.target.value || "").split("|");
          perfil = nome ? { nome, subsede: subsede || "", outros_nomes: outros ? outros.split(",") : [], user_id: userId || "" } : null;
          await carregar();
        });
        if (ehAdmin()) {
          el("mr-ver-como-wrap").hidden = false;
          await preencherVerComo();
          mensagem("Prévia do administrador: escolha um consultor em \"Ver como\" para ver a tela exatamente como ele vê.");
          return;
        }
        const { data, error } = await sb.from("consultor_acessos").select("nome, outros_nomes, subsede").eq("user_id", currentUser.id).maybeSingle();
        if (error || !data) {
          mensagem(error && /does not exist|schema cache/i.test(error.message || "")
            ? "A área do consultor ainda não foi instalada (falta rodar o consultores.sql)."
            : "Seu login ainda não foi ligado ao seu nome na Carteira. Peça ao administrador para liberar seu acesso.", "error");
          return;
        }
        perfil = { ...data, user_id: currentUser.id };
        await carregar();
      }

      async function preencherVerComo() {
        const select = el("mr-ver-como");
        if (!select) return;
        const { data } = await sb.from("consultor_acessos").select("nome, outros_nomes, subsede, user_id").order("nome");
        const ligados = new Map((data || []).map(c => [chave(c.nome), c]));
        const daCarteira = typeof window.nomesCarteira === "function" ? window.nomesCarteira() : [];
        const todos = [...new Set([...(data || []).map(c => c.nome), ...daCarteira])].sort((a, b) => a.localeCompare(b, "pt-BR"));
        const atual = select.value;
        select.replaceChildren(new Option("Escolha um consultor", ""));
        todos.forEach(n => {
          const c = ligados.get(chave(n));
          select.add(new Option(`${n}${c ? " ✓" : ""}`, [n, c?.subsede || "", (c?.outros_nomes || []).join(","), c?.user_id || ""].join("|")));
        });
        if ([...select.options].some(o => o.value === atual)) select.value = atual;
      }

      async function carregar() {
        if (carregando || !perfil) return;
        carregando = true;
        const botao = el("mr-atualizar");
        setLoading(botao, true, "Carregando…");
        mensagem("");
        try {
          const admin = ehAdmin();
          const meus = nomes();
          const doConsultor = r => meus.includes(chave(r.consultor));
          const campos = "periodo_referencia,empresa,cnpj,consultor,cidade,subsede,aprendiz,tipo_contrato,cartao_futuro,contribuicao_mensal,ativo_no_mes";
          const [c, m, p, s, v, t, a, rr] = await Promise.all([
            lerTudo(() => admin ? sb.from("bi_carteira_consultores").select(campos).eq("consultor", perfil.nome) : sb.from("bi_carteira_consultores").select(campos)),
            lerTudo(() => sb.from("bi_aprendiz_historico").select("data_referencia,subsede,meta_numero_jovens,meta_faturamento").eq("tipo", "Matriz")).catch(() => []),
            sb.rpc("portal_minha_posicao", admin ? { p_nome: perfil.nome } : {}).then(r => r.data || null, () => null),
            lerTudo(() => sb.from(SUB_VIEW).select(SUB_FIELDS.join(","))).catch(() => []),
            lerTudo(() => sb.from("vw_vagas_aprendiz_bi").select("*")).catch(() => []),
            sb.rpc("portal_totais_subsede").then(r => r.data || [], () => []),
            (perfil.user_id ? sb.from("consultor_atividades").select("*").eq("user_id", perfil.user_id) : sb.from("consultor_atividades").select("*").eq("consultor", perfil.nome))
              .order("semana", { ascending: false }).limit(26).then(r => r.data || [], () => []),
            perfil.user_id ? sb.from("consultor_reunioes").select("*").eq("user_id", perfil.user_id).order("data", { ascending: false }).limit(300).then(r => r.data || [], () => []) : Promise.resolve([])
          ]);
          reunioes = rr;
          // Evolução desde janeiro (aba "Carteira Subsede" — carteira-resumo.sql). Os nomes lá são curtos
          // ("Elaine"): vale o nome, os "Outros nomes" ou o primeiro nome na mesma subsede.
          resumoMensal = await lerTudo(() => sb.from("bi_carteira_resumo").select("subsede,consultor,mes,faturamento,jovens,tkm")).catch(() => []);
          resumoTotais = await sb.rpc("carteira_resumo_totais").then(r => r.data || [], () => []);
          resumoMensal = casarResumoConsultor(resumoMensal, [perfil.nome, ...(perfil.outros_nomes || [])],
            [perfil.subsede, ...new Set((admin ? c.filter(doConsultor) : c).map(r => r.subsede))]);
          agendaStatus = null;
          if (perfil.user_id) agendaStatus = await sb.from("agenda_status").select("*").eq("user_id", perfil.user_id).maybeSingle()
            .then(r => r.error ? { instalada: false } : { instalada: true, ...(r.data || {}) }, () => ({ instalada: false }));
          contratos = admin ? c.filter(doConsultor) : c;
          totais = t.map(x => ({ ...x, subsede: subsedePadrao(x.subsede) }));
          atividades = a;
          // Unidades em que o consultor tem contratos (para o filtro).
          const uSel = el("mr-unidade"), uAnterior = uSel?.value || "";
          if (uSel) {
            const unidades = [...new Set(contratos.map(r => subsedePadrao(r.subsede)).filter(Boolean))].sort((x, y) => x.localeCompare(y, "pt-BR"));
            uSel.replaceChildren(new Option(unidades.length > 1 ? "Todas as unidades (global)" : "Todas", ""), ...unidades.map(u => new Option(u, u)));
            uSel.value = unidades.includes(uAnterior) ? uAnterior : "";
            el("mr-unidade-wrap").hidden = unidades.length <= 1;
          }
          // Subsede do consultor: a cadastrada no acesso ou a mais comum na carteira dele.
          if (!perfil.subsede) {
            const cont = new Map();
            contratos.forEach(r => cont.set(subsedePadrao(r.subsede), (cont.get(subsedePadrao(r.subsede)) || 0) + 1));
            perfil.subsede = [...cont.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
          }
          const regional = chave(regionalMeta(perfil.subsede));
          metas = m.filter(r => chave(regionalMeta(r.subsede)) === regional);
          posicao = p;
          const daPessoa = (r, campos) => campos.some(k => meus.includes(chave(r[k])));
          subs = s.map(normalizarRegistroSubstituicao).filter(r => !admin || daPessoa(r, ["angariador"]));
          vagas = v.filter(r => !admin || daPessoa(r, ["angariador", "solicitado_por"]));
          const meses = [...new Set(contratos.map(r => periodoKey(r.periodo_referencia)).filter(Boolean))].sort().reverse();
          const sel = el("mr-mes"), anterior = sel.value;
          sel.replaceChildren(...meses.map(x => new Option(periodoLabel(x), x)));
          sel.value = meses.includes(anterior) ? anterior : (meses[0] || "");
          renderizar();
          resumoInicio();
          if (!contratos.length) mensagem(`Nenhum contrato encontrado para "${perfil.nome}" na Carteira. Confira se o nome está igual ao da Carteira.`, "error");
        } catch (error) {
          console.error("Meus resultados:", error);
          mensagem(`Não foi possível carregar seus resultados: ${friendlyError(error)}`, "error");
        } finally {
          carregando = false;
          setLoading(botao, false);
        }
      }

      function metaDoMes(mes) {
        const porMes = new Map();
        metas.forEach(r => {
          const k = periodoKey(r.data_referencia);
          if (!k || k > mes) return;
          if (!porMes.has(k)) porMes.set(k, { mj: 0, mf: 0 });
          porMes.get(k).mj += Number(r.meta_numero_jovens) || 0;
          porMes.get(k).mf += Number(r.meta_faturamento) || 0;
        });
        const ultimo = [...porMes.keys()].sort().at(-1);
        return ultimo ? porMes.get(ultimo) : null;
      }

      // Números do consultor no mês (na unidade escolhida ou em todas) e o total da
      // unidade (todos os consultores) para calcular a participação dele.
      function resumoMes(mes) {
        const un = unidadeSel();
        const linhas = contratos.filter(r => periodoKey(r.periodo_referencia) === mes && (!un || subsedePadrao(r.subsede) === un));
        const ativos = linhas.filter(ativo).length;
        const fat = linhas.reduce((t, r) => t + (Number(r.contribuicao_mensal) || 0), 0);
        const unidadesDoMes = un ? [un] : [...new Set(linhas.map(r => subsedePadrao(r.subsede)))];
        const doTotal = totais.filter(x => x.mes === mes && unidadesDoMes.includes(x.subsede));
        const totalAtivos = doTotal.reduce((t, x) => t + (Number(x.ativos) || 0), 0);
        const totalFat = doTotal.reduce((t, x) => t + (Number(x.faturamento) || 0), 0);
        // A meta só faz sentido para a regional cadastrada do consultor.
        const mesmaRegional = !un || chave(regionalMeta(un)) === chave(regionalMeta(perfil.subsede));
        const meta = mesmaRegional ? metaDoMes(mes) : null;
        return { linhas, ativos, fat, meta, unidadesDoMes, totalAtivos, totalFat,
          partJ: totalAtivos > 0 ? ativos / totalAtivos * 100 : null, partF: totalFat > 0 ? fat / totalFat * 100 : null,
          pj: pctMeta(ativos, meta?.mj || 0), pf: pctMeta(fat, meta?.mf || 0) };
      }

      function renderizar() {
        const mes = el("mr-mes")?.value || "";
        const meses = [...el("mr-mes").options].map(o => o.value).sort();
        const anterior = meses.filter(x => x < mes).at(-1) || "";
        const atual = resumoMes(mes), antes = anterior ? resumoMes(anterior) : null;
        const regionalNome = regionalMeta(perfil.subsede) || "—";
        el("mr-titulo").textContent = ehAdmin() ? `Resultados de ${perfil.nome}` : `Olá, ${perfil.nome.split(" ")[0]}!`;
        const rotuloUnidades = unidadeSel() || (atual.unidadesDoMes.length > 1 ? `todas as suas unidades (${atual.unidadesDoMes.join(", ")})` : (atual.unidadesDoMes[0] || subsedePadrao(perfil.subsede) || "—"));
        el("mr-subtitulo").textContent = `${periodoLabel(mes)} · ${rotuloUnidades}`;

        const pos = posicao?.atual && posicao.mes === mes ? posicao.atual : null;
        const posAntes = pos && posicao?.antes ? posicao.antes : null;
        const mov = pos && posAntes ? posAntes.pos - pos.pos : null;
        const cartao = (titulo, valor, detalhe, classeValor = "", classeDetalhe = "") => `
          <article class="mr-card"><span>${esc(titulo)}</span><strong class="${classeValor}">${esc(valor)}</strong><small class="${classeDetalhe}">${esc(detalhe)}</small></article>`;
        const dAtivos = antes ? atual.ativos - antes.ativos : null, dFat = antes ? atual.fat - antes.fat : null;
        const ondeTotal = unidadeSel() ? unidadeSel() : atual.unidadesDoMes.length > 1 ? "suas unidades" : (atual.unidadesDoMes[0] || "unidade");
        const pctP = v => v == null ? "—" : `${v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
        el("mr-cards").innerHTML = [
          cartao("Jovens ativos", inteiro(atual.ativos), variacao(dAtivos, inteiro), "", classeVar(dAtivos)),
          cartao("Sua participação nos jovens", pctP(atual.partJ),
            atual.totalAtivos ? `${inteiro(atual.ativos)} de ${inteiro(atual.totalAtivos)} jovens de ${ondeTotal}` + (atual.meta ? ` · ${pctTexto(atual.pj)} da meta da regional ${regionalNome}` : "") : "Total da unidade indisponível", "mr-posicao"),
          cartao("Faturamento", moeda(atual.fat), variacao(dFat, moeda), "", classeVar(dFat)),
          cartao("Sua participação no faturamento", pctP(atual.partF),
            atual.totalFat ? `${moeda(atual.fat)} de ${moeda(atual.totalFat)} de ${ondeTotal}` + (atual.meta ? ` · ${pctTexto(atual.pf)} da meta` : "") : "Total da unidade indisponível", "mr-posicao"),
          pos
            ? cartao("Sua posição no ranking", `${pos.pos}º de ${pos.total}`,
                `Na regional: ${pos.pos_regional}º de ${pos.total_regional}` + (mov == null ? "" : mov > 0 ? ` · subiu ${mov}` : mov < 0 ? ` · caiu ${-mov}` : " · mesma posição"),
                "mr-posicao", mov > 0 ? "mr-sobe" : mov < 0 ? "mr-cai" : "")
            : cartao("Sua posição no ranking", "—", posicao ? "Disponível só para o mês mais recente." : "Ranking indisponível no momento.")
        ].join("");

        // Evolução: desde janeiro pela planilha (Carteira Subsede); meses mais novos, pela carteira detalhada.
        const porMesResumo = new Map();
        resumoMensal.forEach(r => {
          const k = String(r.mes).slice(0, 7);
          const x = porMesResumo.get(k) || { ativos: 0, fat: 0 };
          x.ativos += Number(r.jovens) || 0; x.fat += Number(r.faturamento) || 0;
          porMesResumo.set(k, x);
        });
        const chaveMesMr = x => String(x).slice(0, 7);
        const primeiroResumo = [...porMesResumo.keys()].sort()[0];
        const mesesSerie = [...new Set([...[...porMesResumo.keys()], ...meses.map(chaveMesMr)])].sort()
          .filter(k => unidadeSel() || !primeiroResumo || k >= primeiroResumo);
        const doDetalhado = new Map(meses.map(x => [chaveMesMr(x), x]));
        const serie = mesesSerie.map(k => porMesResumo.has(k) && !unidadeSel()
          ? { mes: doDetalhado.get(k) || `${k}-01`, ...porMesResumo.get(k), fonte: "planilha" }
          : doDetalhado.has(k) ? { mes: doDetalhado.get(k), ...resumoMes(doDetalhado.get(k)) } : null).filter(Boolean);
        // % dos jovens da subsede (do mês) que é do consultor — só nos meses da planilha.
        const subsMr = new Set(resumoMensal.map(r => r.subsede));
        const totMes = new Map();
        resumoTotais.filter(t => subsMr.has(t.subsede)).forEach(t => {
          const k = String(t.mes).slice(0, 7), x = totMes.get(k) || { j: 0, f: 0 };
          x.j += Number(t.jovens) || 0; x.f += Number(t.faturamento) || 0; totMes.set(k, x);
        });
        serie.forEach(x => { const t = x.fonte === "planilha" ? totMes.get(String(x.mes).slice(0, 7)) : null; x.partJ = t?.j > 0 ? x.ativos / t.j * 100 : (x.fonte ? null : x.partJ); x.totJ = t?.j || x.totalAtivos || null; });
        const pct1 = v => v == null ? "" : `${v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
        const rotMes = x => new Date(String(x.mes).slice(0, 7) + "-01T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(". de ", "/").replace(" de ", "/").replace(".", "");
        const tabEvo = el("mr-evo-tabela");
        if (tabEvo) {
          tabEvo.innerHTML = serie.length ? `<thead><tr><th></th>${serie.map(x => `<th>${rotMes(x)}</th>`).join("")}</tr></thead><tbody>
            <tr><th>Jovens ativos</th>${serie.map(x => `<td>${inteiro(x.ativos)}</td>`).join("")}</tr>
            <tr><th>% do total de jovens${subsMr.size ? ` (${esc([...subsMr].join(", "))})` : ""}</th>${serie.map(x => `<td>${x.partJ == null ? "—" : pct1(x.partJ)}${x.totJ ? `<small>de ${inteiro(x.totJ)}</small>` : ""}</td>`).join("")}</tr>
            <tr><th>Faturamento</th>${serie.map(x => `<td>${moeda(x.fat)}</td>`).join("")}</tr></tbody>` : "";
        }
        const notaEvo = el("mr-grafico")?.closest("article")?.querySelector(".muted");
        if (notaEvo) notaEvo.textContent = porMesResumo.size && !unidadeSel()
          ? `Jovens ativos e faturamento da sua carteira, mês a mês desde ${periodoLabel(serie[0]?.mes || "")}.`
          : "Jovens ativos e faturamento da sua carteira em cada mês.";
        if (window.Chart && el("mr-grafico")) {
          grafico?.destroy?.();
          grafico = new Chart(el("mr-grafico"), {
            type: "line",
            data: { labels: serie.map(x => serie.length > 6 ? new Date(String(x.mes).slice(0, 7) + "-01T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(". de ", "/").replace(" de ", "/").replace(".", "") : periodoLabel(x.mes)), datasets: [
              { label: "Jovens ativos", data: serie.map(x => x.ativos), borderColor: "#245b91", borderWidth: 3, tension: .35, cubicInterpolationMode: "monotone", yAxisID: "y", fill: "start",
                backgroundColor: ctx => { const a = ctx.chart.chartArea; if (!a) return "#245b9122"; const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom); g.addColorStop(0, "#245b9138"); g.addColorStop(1, "#245b9100"); return g; },
                pointRadius: 4.5, pointHoverRadius: 7, pointBackgroundColor: "#fff", pointBorderColor: "#245b91", pointBorderWidth: 2.5 },
              { label: "Faturamento (R$)", data: serie.map(x => Math.round(x.fat)), borderColor: "#16835b", borderWidth: 2, borderDash: [6, 5], backgroundColor: "#16835b", tension: .35, cubicInterpolationMode: "monotone",
                pointRadius: 2.5, pointBackgroundColor: "#16835b", yAxisID: "y1" }
            ] },
            options: { responsive: true, maintainAspectRatio: false, animation: false,
              plugins: { legend: { position: "bottom", labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8, padding: 18, color: "#4a5b70", font: { size: 12, weight: "600" } } },
                tooltip: { callbacks: { label: ctx => ctx.datasetIndex ? `Faturamento: ${moeda(ctx.raw)}` : `Jovens ativos: ${inteiro(ctx.raw)}` } },
                datalabels: { display: ctx => ctx.datasetIndex === 0, align: "top", anchor: "end", offset: 6, color: "#245b91", font: { weight: "700", size: 10.5 }, textAlign: "center",
                  backgroundColor: "#ffffff", borderColor: "#245b9155", borderWidth: 1, borderRadius: 7, padding: { top: 3, bottom: 3, left: 6, right: 6 },
                  formatter: (v, ctx) => { const pj = serie[ctx.dataIndex]?.partJ; return pj == null ? inteiro(v) : [inteiro(v), `${pct1(pj)} do total`]; } } },
              layout: { padding: { top: 34, left: 16, right: 16 } },
              interaction: { mode: "index", intersect: false },
              scales: { y: { display: false, beginAtZero: false, grace: "35%" },
                y1: { display: false, beginAtZero: false, grace: "60%" },
                x: { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, color: "#6b7a8f", font: { weight: "600" } } } } }
          });
        }

        // Substituições pendentes (não realizadas)
        const pendentes = subs.filter(r => !r._realizada).sort((a, b) => (b._dias ?? -1) - (a._dias ?? -1));
        const atrasadas = pendentes.filter(r => r._atrasada).length;
        el("mr-subs-contagem").textContent = `${inteiro(pendentes.length)} pendente(s) · ${inteiro(atrasadas)} em atraso`;
        el("mr-subs-contagem").className = `mr-contagem ${atrasadas ? "mr-contagem-alerta" : ""}`;
        el("mr-subs-corpo").innerHTML = pendentes.length ? pendentes.slice(0, 50).map(r => `<tr class="${r._atrasada ? "mr-linha-alerta" : ""}">
            <td>${esc(r.jovem || "—")}</td><td>${esc(r.empresa || "—")}</td><td>${r._dias == null ? "—" : inteiro(r._dias)}</td>
            <td>${r._atrasada ? '<span class="mr-selo mr-selo-alerta">Em atraso</span>' : '<span class="mr-selo">No prazo</span>'}</td></tr>`).join("")
          : '<tr><td colspan="4">Nenhuma substituição pendente. 👏</td></tr>';

        // Vagas em aberto
        const aberta = r => {
          const st = normalize(r.status_simplificado || r.status).toUpperCase();
          return (st.includes("ABERT") || st.includes("AGUARDANDO") || st.includes("PENDENTE")) && !st.includes("FECHAD") && !st.includes("CANCEL");
        };
        const hoje = Date.now();
        const abertas = vagas.filter(aberta).map(r => {
          const d = txt(r.solicitado_em || r.data_solicitacao).slice(0, 10);
          const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T12:00:00").getTime() : NaN;
          return { ...r, dias: Number.isNaN(t) ? null : Math.floor((hoje - t) / 864e5) };
        }).sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
        const antigas = abertas.filter(r => (r.dias ?? 0) > 30).length;
        el("mr-vagas-contagem").textContent = `${inteiro(abertas.length)} em aberto · ${inteiro(antigas)} há mais de 30 dias`;
        el("mr-vagas-contagem").className = `mr-contagem ${antigas ? "mr-contagem-atencao" : ""}`;
        el("mr-vagas-corpo").innerHTML = abertas.length ? abertas.slice(0, 50).map(r => `<tr class="${(r.dias ?? 0) > 30 ? "mr-linha-atencao" : ""}">
            <td>${esc(r.empresa || r.razao_social || "—")}</td><td>${esc(r.curso_bi || r.curso || r.nome_curso || "—")}</td><td>${r.dias == null ? "—" : inteiro(r.dias)}</td></tr>`).join("")
          : '<tr><td colspan="3">Nenhuma vaga em aberto.</td></tr>';

        renderizarReunioes();
        renderizarAtividades();

        // Contratos do mês
        el("mr-contratos-corpo").innerHTML = atual.linhas.length ? atual.linhas
          .sort((a, b) => txt(a.empresa).localeCompare(txt(b.empresa), "pt-BR"))
          .map(r => `<tr><td>${esc(r.empresa || "—")}</td><td>${esc(r.cnpj || "—")}</td><td>${esc(r.aprendiz || "—")}</td><td>${esc(r.cidade || "—")}</td>
            <td>${esc(r.tipo_contrato || "—")}</td><td>${ativo(r) ? "Ativo" : "Inativo"}</td><td>${moeda(r.contribuicao_mensal)}</td></tr>`).join("")
          : '<tr><td colspan="7">Nenhum contrato neste mês.</td></tr>';
      }

      // ---------- reuniões e ligações por semana
      function renderizarAtividades() {
        const sel = el("mr-ativ-semana");
        if (!sel) return;
        const atual = sel.value;
        const semanas = Array.from({ length: 8 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 7 * i); return segundaFeira(d); });
        sel.replaceChildren(...semanas.map((w, i) => {
          const fim = new Date(w + "T12:00:00"); fim.setDate(fim.getDate() + 6);
          return new Option(`${i === 0 ? "Esta semana" : i === 1 ? "Semana passada" : "Semana"} · ${dataBR(w)} a ${fim.toLocaleDateString("pt-BR")}`, w);
        }));
        sel.value = semanas.includes(atual) ? atual : semanas[0];
        // Admin (prévia) só consulta; quem preenche é o próprio consultor.
        el("mr-ativ-form").hidden = !podeAnotar();
        preencherSemana();
        const ult4 = atividades.slice(0, 4);
        const mediaL = ult4.length ? Math.round(ult4.reduce((t, x) => t + (Number(x.ligacoes) || 0), 0) / ult4.length) : 0;
        const mediaR = Math.round(semanas.slice(0, 4).reduce((t, w) => t + reunioesDaSemana(w), 0) / 4 * 10) / 10;
        el("mr-ativ-resumo").textContent = atividades.length || reunioes.length
          ? `Média das últimas 4 semanas: ${mediaR.toLocaleString("pt-BR")} reuniões · ${inteiro(mediaL)} ligações`
          : "Nenhuma semana preenchida";
        el("mr-ativ-corpo").innerHTML = atividades.length ? atividades.map(x => `<tr><td>${dataBR(x.semana)}</td><td>${inteiro(reunioesDaSemana(x.semana))}</td><td>${inteiro(x.ligacoes)}</td><td>${esc(x.observacao || "—")}</td></tr>`).join("")
          : `<tr><td colspan="4">${podeAnotar() ? "Preencha a primeira semana acima." : ehAdmin() ? "Este consultor ainda não tem login ligado (Administração → Acesso dos consultores)." : "O consultor ainda não preencheu nenhuma semana."}</td></tr>`;
      }
      // ---------- lista de reuniões
      function reunioesDaSemana(segunda) {
        const ini = new Date(segunda + "T00:00:00"), fim = new Date(ini); fim.setDate(fim.getDate() + 7);
        return reunioes.filter(r => { const d = new Date(r.data + "T12:00:00"); return d >= ini && d < fim && r.andamento !== "Cancelada"; }).length;
      }
      function msgReu(t, tipo = "info") { const m = el("mr-reu-mensagem"); if (m) { m.textContent = t; m.dataset.tipo = tipo; } }
      const ANDAMENTOS = ["Agendada", "Realizada", "Proposta enviada", "Em negociação", "Fechada (contratou)", "Sem interesse", "Cancelada"];
      const classeAndamento = a => a === "Fechada (contratou)" ? "ok" : a === "Sem interesse" || a === "Cancelada" ? "perdida" : a === "Agendada" ? "agendada" : "andamento";
      function renderizarReunioes() {
        const corpo = el("mr-reu-corpo");
        if (!corpo) return;
        el("mr-reu-form").hidden = !podeAnotar();
        if (!el("mr-reu-data").value) el("mr-reu-data").value = new Date().toISOString().slice(0, 10);
        const hoje = new Date().toISOString().slice(0, 10);
        const ha30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
        const lista = reunioes.filter(r => filtroReu === "proximas" ? r.data >= hoje && r.andamento !== "Cancelada"
          : filtroReu === "abertas" ? ANDAMENTO_ABERTO.includes(r.andamento)
          : filtroReu === "30" ? r.data >= ha30 && r.data <= hoje : true)
          .sort((a, b) => filtroReu === "proximas" ? a.data.localeCompare(b.data) : b.data.localeCompare(a.data));
        const ult30 = reunioes.filter(r => r.data >= ha30 && r.data <= hoje);
        const fechadas = ult30.filter(r => r.andamento === "Fechada (contratou)").length;
        const proximas = reunioes.filter(r => r.data >= hoje && r.andamento === "Agendada").length;
        const info = el("mr-agenda-info");
        if (info) {
          const st = agendaStatus;
          info.hidden = !st?.instalada;
          if (st?.instalada) {
            const quando = st.ultima_sync ? (() => { const m = Math.round((Date.now() - new Date(st.ultima_sync)) / 60000); return m < 2 ? "agora há pouco" : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} dia(s)`; })() : "";
            info.className = "mr-agenda-info" + (st.erro ? " erro" : "");
            info.innerHTML = st.erro
              ? `⚠ <strong>Google Agenda:</strong> ${esc(st.erro)}`
              : st.ultima_sync
                ? `📅 <strong>Ligada à Google Agenda</strong> · atualizada ${quando}. O que você agenda na Google Agenda entra aqui sozinho (menos os eventos marcados como Particular).`
                : `📅 O que você agendar na Google Agenda vai aparecer aqui sozinho, depois que a agenda for ligada ao portal.`;
          }
        }
        el("mr-reu-resumo").textContent = reunioes.length
          ? `Últimos 30 dias: ${inteiro(ult30.length)} reuniões · ${inteiro(fechadas)} fechada(s) · ${inteiro(proximas)} agendada(s) pela frente`
          : "Nenhuma reunião anotada";
        corpo.innerHTML = lista.length ? lista.map(r => `<tr data-reu-id="${r.id}" class="${podeAnotar() ? "mr-reu-clicavel" : ""}">
            <td><strong>${dataBR(r.data)}</strong>${r.hora ? `<small>${esc(String(r.hora).slice(0, 5))}</small>` : ""}${r.origem === "Google Agenda" ? '<span class="mr-google" title="Veio da Google Agenda. Para mudar data ou horário, mude na Google Agenda.">Google Agenda</span>' : ""}</td>
            <td>${esc(r.empresa)}</td><td>${esc(r.contato || "—")}</td>
            <td>${podeAnotar()
              ? `<select class="mr-reu-andamento ${classeAndamento(r.andamento)}" data-reu-andamento="${r.id}" aria-label="Andamento">${ANDAMENTOS.map(a => `<option ${a === r.andamento ? "selected" : ""}>${a}</option>`).join("")}</select>`
              : `<span class="mr-reu-selo ${classeAndamento(r.andamento)}">${esc(r.andamento)}</span>`}</td>
            <td>${esc(r.observacao || "—")}</td></tr>`).join("")
          : `<tr><td colspan="5">${reunioes.length ? "Nenhuma reunião neste filtro." : podeAnotar() ? "Anote a primeira reunião acima." : ehAdmin() && !perfil?.user_id ? "Este consultor ainda não tem login ligado (Administração → Acesso dos consultores)." : "Nenhuma reunião anotada."}</td></tr>`;
      }
      function limparReuniao() {
        ["mr-reu-id", "mr-reu-hora", "mr-reu-empresa", "mr-reu-contato", "mr-reu-obs"].forEach(id => { el(id).value = ""; });
        el("mr-reu-data").value = new Date().toISOString().slice(0, 10);
        el("mr-reu-andamento").value = "Agendada";
        el("mr-reu-salvar").textContent = "Salvar reunião";
        el("mr-reu-nova").hidden = true;
      }
      function editarReuniao(id) {
        const r = reunioes.find(x => x.id === id);
        if (!r) return;
        el("mr-reu-id").value = r.id; el("mr-reu-data").value = r.data; el("mr-reu-hora").value = r.hora ? String(r.hora).slice(0, 5) : "";
        el("mr-reu-empresa").value = r.empresa || ""; el("mr-reu-contato").value = r.contato || "";
        el("mr-reu-andamento").value = r.andamento; el("mr-reu-obs").value = r.observacao || "";
        el("mr-reu-salvar").textContent = "Salvar alterações";
        el("mr-reu-nova").hidden = false;
        el("mr-reu-form").scrollIntoView({ behavior: "smooth", block: "center" });
      }
      async function salvarReuniao() {
        const botao = el("mr-reu-salvar"), id = Number(el("mr-reu-id").value) || null;
        const dados = { user_id: perfil.user_id, data: el("mr-reu-data").value, hora: el("mr-reu-hora").value || null,
          empresa: el("mr-reu-empresa").value.trim(), contato: el("mr-reu-contato").value.trim() || null,
          andamento: el("mr-reu-andamento").value, observacao: el("mr-reu-obs").value.trim() || null };
        if (!dados.data) { msgReu("Escolha a data da reunião.", "error"); return; }
        if (!dados.empresa) { msgReu("Digite o nome da empresa.", "error"); return; }
        setLoading(botao, true, "Salvando…");
        try {
          const r = id ? await sb.from("consultor_reunioes").update(dados).eq("id", id) : await sb.from("consultor_reunioes").insert(dados);
          if (r.error) throw r.error;
          const { data } = await sb.from("consultor_reunioes").select("*").eq("user_id", perfil.user_id).order("data", { ascending: false }).limit(300);
          reunioes = data || reunioes;
          limparReuniao();
          renderizarReunioes(); renderizarAtividades();
          msgReu(id ? "Reunião atualizada." : "Reunião anotada!", "success");
        } catch (error) {
          msgReu(/does not exist|schema cache/i.test(error?.message || "") ? "Falta rodar o consultores-v3.sql no Supabase." : `Não foi possível salvar: ${friendlyError(error)}`, "error");
        } finally {
          setLoading(botao, false);
        }
      }

      function preencherSemana() {
        const w = el("mr-ativ-semana")?.value, x = atividades.find(a => a.semana === w);
        el("mr-ativ-reunioes").value = w ? String(reunioesDaSemana(w)) : "";
        el("mr-ativ-ligacoes").value = x ? x.ligacoes : "";
        el("mr-ativ-obs").value = x?.observacao || "";
      }
      async function salvarSemana() {
        const msg = el("mr-ativ-mensagem"), botao = el("mr-ativ-salvar");
        const semana = el("mr-ativ-semana").value;
        const qtdReunioes = reunioesDaSemana(semana), ligacoes = Number(el("mr-ativ-ligacoes").value || 0);
        if (!(ligacoes >= 0)) { msg.textContent = "Use só números (0 ou mais)."; msg.dataset.tipo = "error"; return; }
        setLoading(botao, true, "Salvando…");
        try {
          const { error } = await sb.from("consultor_atividades").upsert({
            user_id: perfil.user_id, semana, reunioes: qtdReunioes, ligacoes, observacao: el("mr-ativ-obs").value.trim() || null
          }, { onConflict: "user_id,semana" });
          if (error) throw error;
          const { data } = await sb.from("consultor_atividades").select("*").eq("user_id", perfil.user_id).order("semana", { ascending: false }).limit(26);
          atividades = data || atividades;
          renderizarAtividades();
          msg.textContent = "Semana salva!"; msg.dataset.tipo = "success";
        } catch (error) {
          msg.textContent = /does not exist|schema cache/i.test(error?.message || "") ? "Falta rodar o consultores-v2.sql no Supabase." : `Não foi possível salvar: ${friendlyError(error)}`;
          msg.dataset.tipo = "error";
        } finally {
          setLoading(botao, false);
        }
      }

      // ---------- PDF do consultor (gerado pela função relatorio-semanal)
      async function baixarPdf() {
        const botao = el("mr-pdf");
        setLoading(botao, true, "Gerando PDF…");
        try {
          const corpo = { acao: "baixar_consultor" };
          if (ehAdmin()) corpo.consultor = perfil?.nome;
          const { data, error } = await sb.functions.invoke("relatorio-semanal", { body: corpo });
          if (error || !data?.pdf_base64) {
            let detalhe = data?.error || error?.message || "";
            try { const j = await error?.context?.json(); detalhe = j?.error || detalhe; } catch (_) { /* sem JSON */ }
            throw new Error(detalhe || "erro ao gerar");
          }
          const bytes = Uint8Array.from(atob(data.pdf_base64), c => c.charCodeAt(0));
          const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
          const a = document.createElement("a");
          a.href = url; a.download = data.nome || "meu-relatorio.pdf"; a.style.display = "none";
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        } catch (error) {
          mensagem(`Não foi possível gerar o PDF: ${error.message}`, "error");
        } finally {
          setLoading(botao, false);
        }
      }

      function resumoInicio() {
        if (!ehConsultor() || typeof window.atualizarResumoInicio !== "function") return;
        const mes = [...el("mr-mes").options].map(o => o.value).sort().at(-1);
        if (!mes) return;
        const r = resumoMes(mes);
        const pendentes = subs.filter(x => !x._realizada), atrasadas = pendentes.filter(x => x._atrasada);
        window.atualizarResumoInicio("meus", {
          cards: [
            { titulo: "Sua parte da meta de jovens", valor: pctTexto(r.pj), detalhe: `${inteiro(r.ativos)} jovens ativos · ${periodoLabel(mes)}`, alvo: "#meus-resultados-section", tom: r.pj > 100 ? "ok" : r.pj >= 90 ? "atencao" : "alerta" },
            ...(posicao?.atual ? [{ titulo: "Sua posição no ranking", valor: `${posicao.atual.pos}º de ${posicao.atual.total}`, detalhe: `Na regional: ${posicao.atual.pos_regional}º de ${posicao.atual.total_regional}`, alvo: "#meus-resultados-section" }] : []),
            { titulo: "Suas substituições pendentes", valor: inteiro(pendentes.length), detalhe: `${inteiro(atrasadas.length)} em atraso`, alvo: "#meus-resultados-section", tom: atrasadas.length ? "alerta" : "ok" }
          ],
          alertas: atrasadas.length ? [{ nivel: atrasadas.some(x => (x._dias ?? 0) > 60) ? "alto" : "medio", alvo: "#meus-resultados-section",
            texto: `Você tem ${atrasadas.length} substituição(ões) em atraso. A mais antiga está há ${inteiro(atrasadas.reduce((m, x) => Math.max(m, x._dias ?? 0), 0))} dias.` }] : []
        });
      }

      function exportar() {
        const mes = el("mr-mes")?.value || "";
        const r = resumoMes(mes);
        baixarExcel(`meus-resultados-${mes || dataArquivo()}.xlsx`, [{
          nome: "Meus contratos", titulo: `${perfil?.nome || "Consultor"} — contratos de ${periodoLabel(mes)}`,
          colunas: [{ titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Aprendiz / Contrato" }, { titulo: "Cidade" }, { titulo: "Tipo" }, { titulo: "Situação" }, { titulo: "Contribuição mensal", tipo: "moeda" }],
          linhas: r.linhas.map(x => [x.empresa, x.cnpj, x.aprendiz, x.cidade, x.tipo_contrato, ativo(x) ? "Ativo" : "Inativo", x.contribuicao_mensal])
        }]);
      }

      window.configurarMeusResultados = () => configurar().catch(e => console.error("Meus resultados:", e));
      window.verComoConsultor = async valor => {
        const sel = el("mr-ver-como");
        if (!sel) return;
        await preencherVerComo();
        const opcao = [...sel.options].find(o => o.value.split("|")[0] === valor);
        if (opcao) { sel.value = opcao.value; sel.dispatchEvent(new Event("change")); }
        el("meus-resultados-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
      };
    })();

    // ==================================================
    // PROJEÇÃO DE META — próximos 4 meses
    // A meta parte do resultado do último mês fechado antes do período (para
    // janeiro, o de dezembro) e cresce mês a mês: por valor, % ao mês ou
    // quantidade ao mês. Coordenador e superintendência sugerem; o Sr. Francisco
    // define a meta final. Banco: projecao.sql.
    // ==================================================
    (() => {
      const el = id => document.getElementById(id);
      const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      const ORIGENS = ["coordenador", "captacao", "superintendencia", "final"];
      const NOME_ORIGEM = { coordenador: "Coordenador", captacao: "Coord. Captação", superintendencia: "Superintendência", final: "Presidência" };
      const TITULO_ORIGEM = { coordenador: "Coordenador", captacao: "Coord. Captação (Flávia)", superintendencia: "Superintendência", final: "Presidência — Sr. Francisco (meta final)" };
      const INDICADORES = {
        aprendiz_jovens: { nome: "Aprendiz · jovens", fonte: "aprendiz", campo: "jovens", dinheiro: false },
        aprendiz_faturamento: { nome: "Aprendiz · faturamento", fonte: "aprendiz", campo: "faturamento", dinheiro: true },
        estagio_jovens: { nome: "Estágio · jovens", fonte: "estagio", campo: "jovens", dinheiro: false },
        estagio_faturamento: { nome: "Estágio · faturamento", fonte: "estagio", campo: "faturamento", dinheiro: true },
        // Ticket médio = faturamento ÷ jovens. Calculado sozinho (não se digita).
        aprendiz_ticket: { nome: "Aprendiz · ticket médio", fonte: "aprendiz", campo: "ticket", dinheiro: true, ticket: true, jov: "aprendiz_jovens", fat: "aprendiz_faturamento" },
        estagio_ticket: { nome: "Estágio · ticket médio", fonte: "estagio", campo: "ticket", dinheiro: true, ticket: true, jov: "estagio_jovens", fat: "estagio_faturamento" }
      };
      const indBase = ind => INDICADORES[ind]?.ticket ? INDICADORES[ind].jov : ind;
      const razao = (f, j) => f != null && j > 0 ? f / j : null;
      const mapaRazao = (mf, mj) => { const m = new Map(); mf.forEach((v, k) => { const r = razao(v, mj.get(k)); if (r != null) m.set(k, r); }); return m; };
      // Estados: o que não é SC nem EAD é PR.
      const estadoDe = un => estadoDaSubsede(subsedeDe(un));
      const NOME_ESTADO = { "": "Todas as subsedes", PR: "Paraná", SC: "Santa Catarina", EAD: "EAD Global" };
      // "Todas as subsedes" (ou só as de um estado): chave "__grupo:UF".
      const GRUPO = "__grupo:", OPCAO_GRUPO = "__grupo";
      const ehGrupo = k => String(k).startsWith(GRUPO);
      const estado = () => el("pj-estado")?.value || "";
      const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
      const addMes = (ym, n) => { const [a, m] = ym.split("-").map(Number); const d = new Date(a, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
      const rotuloMes = ym => ym ? `${MESES[Number(ym.slice(5, 7)) - 1]}/${ym.slice(2, 4)}` : "—";
      const mesHoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
      const unidadeProjecao = nome => { const p = subsedePadrao(nome); return /^polos\b/i.test(p) ? p : regionalMeta(nome); };
      // Quadrimestres: 1º = jan a abr, 2º = mai a ago, 3º = set a dez.
      const inicioQuadrimestre = ym => { const [a, m] = ym.split("-").map(Number); return `${a}-${String(Math.floor((m - 1) / 4) * 4 + 1).padStart(2, "0")}`; };
      const numeroQuadrimestre = ym => Math.floor((Number(ym.slice(5, 7)) - 1) / 4) + 1;
      const nomeQuadrimestre = ym => `${numeroQuadrimestre(ym)}º Quadrimestre ${ym.slice(0, 4)}`;
      // Polos: gravados como "Subsede › Polo". O TOTAL da subsede (matriz + polos) é a chave "__total:Subsede".
      const SEP = " › ", TOTAL = "__total:";
      const ehTotal = k => String(k).startsWith(TOTAL);
      const subsedeDe = k => ehTotal(k) ? k.slice(TOTAL.length) : String(k).split(SEP)[0];
      const nomeGrupo = k => { const uf = String(k).slice(GRUPO.length); return uf ? `Total ${NOME_ESTADO[uf]}` : "Total — todas as subsedes"; };
      const nomeLocal = k => ehGrupo(k) ? nomeGrupo(k) : ehTotal(k) ? `${subsedeDe(k)} — total (matriz + polos)` : k.includes(SEP) ? `Polo ${k.split(SEP)[1]}` : `${k} — matriz`;
      const nomeCurto = k => ehGrupo(k) ? nomeGrupo(k) : ehTotal(k) ? `${subsedeDe(k)} (total)` : k.includes(SEP) ? k.split(SEP)[1] : k;

      let iniciado = false, papel = null, indicador = "aprendiz_jovens", grafico = null, unidadesCoordenador = null;
      let historico = [], metas = new Map(), observacoes = new Map();
      const edicoes = new Map(), edicoesObs = new Map();

      // Na aba de ticket médio nada se digita: ele vem de jovens e faturamento.
      const editaveisAqui = () => info().ticket ? [] : editaveis();
      // Quem vê o quê: Presidência e administrador veem as 3 colunas; Superintendência vê
      // Coordenador e Superintendência; Coordenador vê só a dele (o banco também garante isso).
      const visiveis = () => papel === "admin" || papel === "francisco" ? ORIGENS
        : papel === "superintendencia" ? ["coordenador", "captacao", "superintendencia"]
        : papel === "captacao" ? ["coordenador", "captacao", "superintendencia"] : ["coordenador"];
      const editaveis = () => papel === "admin" ? ORIGENS
        : papel === "superintendencia" ? ["superintendencia"] : papel === "captacao" ? ["captacao"] : papel === "francisco" ? ["final"] : papel === "coordenador" ? ["coordenador"] : [];
      const ciclo = () => el("pj-ciclo")?.value || addMes(mesHoje(), 1);
      const mesesCiclo = () => [0, 1, 2, 3].map(i => addMes(ciclo(), i));
      const unidade = () => el("pj-unidade")?.value || "";
      // O que está aberto na tela: a matriz, um polo ou o total da subsede.
      const alvo = () => { const u = unidade(); return u === OPCAO_GRUPO ? GRUPO + estado() : u && locaisDe(u).length > 1 ? TOTAL + u : u; };
      let origemGrade = "";
      // Matriz + polos da subsede (no indicador escolhido; Estágio não tem polos).
      function locaisDe(un, ind = indicador) {
        ind = indBase(ind);
        if (un === OPCAO_GRUPO || ehGrupo(un)) return [un];
        const fonte = info(ind).fonte, set = new Set([un]);
        historico.forEach(r => { if (r.fonte === fonte && r.unidade.startsWith(un + SEP)) set.add(r.unidade); });
        metas.forEach(x => { if (x.indicador === ind && String(x.unidade).startsWith(un + SEP)) set.add(x.unidade); });
        const todos = [...set].filter(k => k !== un).sort((a, b) => a.localeCompare(b, "pt-BR"));
        // Caso 1: a "Matriz" do BI já é a soma de todos os polos → só os polos (a matriz sairia em dobro).
        if (todos.length && matrizEhSoma(un, todos, ind)) return todos;
        // Caso 2: o BI repete a sede dentro dos polos (ex.: "Curitiba › Curitiba") → essa linha já é a matriz.
        const polos = todos.filter(k => !poloEhSede(k));
        if (!polos.length) return [un];
        // Em algumas subsedes o BI já traz a "Matriz" como a soma dos polos (ex.: Grande Florianópolis = Criciúma +
        // Florianópolis + Palhoça…). Aí a matriz não entra como linha, senão o total soma duas vezes.
        return [un, ...polos];
      }
      const cacheSoma = new Map();
      function matrizEhSoma(un, polos, ind) {
        const fonte = info(ind).fonte, ck = `${fonte}|${un}`;
        if (cacheSoma.has(ck)) return cacheSoma.get(ck);
        const m = new Map(), p = new Map();
        historico.forEach(r => {
          if (r.fonte !== fonte) return;
          const v = Number(r.jovens) || 0;
          if (r.unidade === un) m.set(r.mes, (m.get(r.mes) || 0) + v);
          else if (polos.includes(r.unidade)) p.set(r.mes, (p.get(r.mes) || 0) + v);
        });
        // Compara os últimos meses em que existem os dois.
        const meses = [...m.keys()].filter(x => p.has(x)).sort().slice(-3);
        const soma = meses.length > 0 && meses.every(x => Math.abs(m.get(x) - p.get(x)) <= Math.max(1, m.get(x) * 0.005));
        cacheSoma.set(ck, soma);
        return soma;
      }
      // O BI repete a sede dentro dos polos (ex.: "Curitiba › Curitiba"): ela já é a matriz.
      const poloEhSede = k => { const [sub, polo] = String(k).split(SEP); return !!polo && normalize(polo) === normalize(sub); };
      const chavesDe = (k, ind = indicador) => ehGrupo(k)
        ? unidadesDoGrupo(k.slice(GRUPO.length), ind).flatMap(u => locaisDe(u, ind))
        : ehTotal(k) ? locaisDe(subsedeDe(k), ind) : [k];
      function unidadesDoGrupo(uf, ind = indicador) { return unidadesPermitidas(ind).filter(u => !uf || estadoDe(u) === uf); }
      const info = (ind = indicador) => INDICADORES[ind];
      const digitadoGrade = new Map(); // o % / quantidade que a pessoa digitou (não recalcula de volta e "some" com o arredondamento)
      const arred = (v, ind = indicador) => v == null ? null : info(ind).ticket ? Math.round(v) : Math.round(v); // R$ arredonda no real (antes era de 100 em 100 e "comia" % pequenos nos polos menores)
      const fmt = (v, ind = indicador) => v == null || Number.isNaN(v) ? "—" : info(ind).dinheiro
        ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(v)
        : Math.round(v).toLocaleString("pt-BR");
      const pct = v => v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
      const cresc = (v, antes) => v != null && antes > 0 ? v / antes - 1 : null;
      const chaveMeta = (mes, un, ind, origem) => `${mes}|${un}|${ind}|${origem}`;
      const chaveObs = (cic, un, origem) => `${cic}|${un}|${origem}`;

      function mensagem(texto, tipo = "info") {
        const m = el("pj-mensagem");
        if (!m) return;
        m.textContent = texto || "";
        m.dataset.tipo = tipo;
      }

      // ---------- dados
      // Soma de uma subsede inteira (matriz + polos). Nos meses em que os polos ainda não existiam na base
      // (ex.: jan a abr/26), a linha da matriz já era a subsede completa: usa ela.
      function somaSubsede(sub, ind, col) {
        const fonte = info(ind).fonte, ks = locaisDe(sub, ind), mapa = new Map(), matriz = new Map();
        historico.forEach(r => {
          if (r.fonte !== fonte) return;
          if (ks.includes(r.unidade)) mapa.set(r.mes, (mapa.get(r.mes) || 0) + (Number(r[col]) || 0));
          else if (r.unidade === sub) matriz.set(r.mes, (matriz.get(r.mes) || 0) + (Number(r[col]) || 0));
        });
        matriz.forEach((v, m) => { if (!mapa.has(m)) mapa.set(m, v); });
        return mapa;
      }
      function somaChave(un, ind, col) {
        if (ehTotal(un)) return somaSubsede(subsedeDe(un), ind, col);
        if (ehGrupo(un)) {
          const mapa = new Map();
          unidadesDoGrupo(un.slice(GRUPO.length), ind).forEach(u => somaSubsede(u, ind, col).forEach((v, m) => mapa.set(m, (mapa.get(m) || 0) + v)));
          return mapa;
        }
        const fonte = info(ind).fonte, mapa = new Map();
        historico.filter(r => r.fonte === fonte && r.unidade === un).forEach(r => mapa.set(r.mes, (mapa.get(r.mes) || 0) + (Number(r[col]) || 0)));
        return mapa;
      }
      function serie(un, ind = indicador) {
        if (info(ind).ticket) { const m = mapaRazao(serie(un, info(ind).fat), serie(un, info(ind).jov)); m.ticket = { un, ind }; return m; }
        return somaChave(un, ind, info(ind).campo);
      }
      function metaOficial(un, ind = indicador) {
        if (info(ind).ticket) return mapaRazao(metaOficial(un, info(ind).fat), metaOficial(un, info(ind).jov));
        const c = info(ind).campo === "jovens" ? "meta_jovens" : "meta_faturamento";
        const mapa = somaChave(un, ind, c);
        mapa.forEach((v, m) => { if (!(v > 0)) mapa.delete(m); });
        return mapa;
      }
      function valorMeta(mes, un, ind, origem) {
        if (info(ind).ticket) return razao(valorMeta(mes, un, info(ind).fat, origem), valorMeta(mes, un, info(ind).jov, origem));
        // Total da subsede (ou de todas as subsedes) = soma do que já tem valor.
        if (ehTotal(un) || ehGrupo(un)) {
          const vals = chavesDe(un, ind).map(k => valorMeta(mes, k, ind, origem)).filter(v => v != null);
          return vals.length ? vals.reduce((t, v) => t + v, 0) : null;
        }
        const k = chaveMeta(mes, un, ind, origem);
        if (edicoes.has(k)) { const v = edicoes.get(k); return v === "" || v == null ? null : Number(v); }
        return metas.has(k) ? Number(metas.get(k).valor) : null;
      }

      // Base: resultado do último mês fechado antes do período (para janeiro, dezembro).
      function base(mapa) {
        const meses = [...mapa.keys()].filter(m => m < ciclo() && mapa.get(m) > 0).sort();
        const mes = meses.at(-1);
        return mes ? { mes, valor: mapa.get(mes), esperado: addMes(ciclo(), -1) } : null;
      }
      // Ritmo: crescimento médio ao mês nos últimos 6 meses até a base.
      function ritmo(mapa, b) {
        if (!b) return null;
        const fatores = [];
        for (let i = 0, m = b.mes; i < 6; i++, m = addMes(m, -1)) {
          const atual = mapa.get(m), antes = mapa.get(addMes(m, -1));
          if (atual > 0 && antes > 0) fatores.push(atual / antes);
        }
        if (!fatores.length) return null;
        const r = Math.pow(fatores.reduce((p, f) => p * f, 1), 1 / fatores.length) - 1;
        return Math.max(-0.05, Math.min(0.05, r));
      }
      function projetar(mapa, ind = indicador) {
        if (mapa.ticket) {
          const { un, ind: i } = mapa.ticket, f = projetar(serie(un, info(i).fat), info(i).fat), j = projetar(serie(un, info(i).jov), info(i).jov);
          return f.map((v, n) => { const r = razao(v, j[n]); return r == null ? null : Math.round(r); });
        }
        const b = base(mapa), r = ritmo(mapa, b);
        if (!b) return [null, null, null, null];
        return [1, 2, 3, 4].map(i => arred(b.valor * Math.pow(1 + (r ?? 0), i), ind));
      }

      function resumoUnidade(un, ind = indicador) {
        const meses = mesesCiclo(), mapa = serie(un, ind), b = base(mapa), proj = projetar(mapa, ind);
        const r = { base: b, ritmo: ritmo(mapa, b), proj, projFim: proj[3] };
        ORIGENS.forEach(o => {
          const vals = meses.map(m => valorMeta(m, un, ind, o));
          r[o] = vals.every(v => v != null) ? vals : null;
          r[o + "Fim"] = r[o] ? r[o][3] : null;
        });
        return r;
      }
      const noPeriodo = (fimV, b) => cresc(fimV, b?.valor);
      const aoMes = (fimV, b) => { const t = noPeriodo(fimV, b); return t == null || t <= -1 ? null : Math.pow(1 + t, 1 / 4) - 1; };

      // ---------- preencher rápido
      // Meses marcados no "Preencher rápido" (dá para aplicar só em jan e fev, por exemplo).
      const mesesEscolhidos = { principal: [true, true, true, true], polos: [true, true, true, true] };
      function renderizarEscolhaMeses(qual) {
        const caixa = el(qual === "polos" ? "pj-polos-meses" : "pj-preencher-meses");
        if (!caixa) return;
        caixa.innerHTML = `<span>Meses</span>` + mesesCiclo().map((m, i) =>
          `<label><input type="checkbox" data-pj-mes="${i}" data-pj-qual="${qual}" ${mesesEscolhidos[qual][i] ? "checked" : ""}> ${rotuloMes(m)}</label>`).join("");
      }
      // Calcula os 4 meses: nos marcados aplica a regra; nos outros mantém o que já está.
      // O % e a quantidade são sempre sobre o mês anterior (o 1º mês, sobre a base).
      function valoresComMeses(un, modo, n, marcados, origem) {
        const mapa = serie(un), b = base(mapa), meses = mesesCiclo();
        if (modo === "projecao") { const pr = projetar(mapa); return meses.map((m, i) => marcados[i] ? pr[i] : valorMeta(m, un, indicador, origem)); }
        if (!b || !Number.isFinite(n)) return null;
        let antes = b.valor;
        return meses.map((m, i) => {
          let v = valorMeta(m, un, indicador, origem);
          if (marcados[i]) v = arred(modo === "pct" ? antes * (1 + n / 100) : modo === "qtd" ? antes + n : b.valor + (n - b.valor) * (i + 1) / 4);
          if (v != null) antes = Math.max(0, v);
          return v == null ? null : Math.max(0, v);
        });
      }
      function valoresPreencher(un) {
        const modo = el("pj-preencher-modo").value, n = Number(el("pj-preencher-valor").value);
        return valoresComMeses(un, modo, n, mesesEscolhidos.principal, el("pj-preencher-coluna").value || editaveis()[0]);
      }
      function atualizarPreencher() {
        const d = info(), modo = el("pj-preencher-modo").value;
        el("pj-preencher-rotulo").textContent = modo === "pct" ? "% ao mês"
          : modo === "qtd" ? (d.dinheiro ? "R$ a mais por mês" : "Jovens a mais por mês")
          : `Valor em ${rotuloMes(mesesCiclo()[3])}`;
        el("pj-preencher-valor-wrap").hidden = modo === "projecao";
        el("pj-preencher-valor").step = modo === "pct" ? "0.1" : d.dinheiro ? "100" : "1";
        renderizarEscolhaMeses("principal");
        const vals = alvo() ? valoresPreencher(alvo()) : null;
        const b = base(serie(alvo()));
        if (el("pj-flag")) el("pj-flag").textContent = `Definição ${nomeQuadrimestre(ciclo())}`;
        if (el("pj-polos-flag")) el("pj-polos-flag").textContent = `Definição ${nomeQuadrimestre(ciclo())}`;
        if (!vals || !b) { el("pj-preencher-previa").innerHTML = "Sem resultado anterior para usar como base."; return; }
        const linha = `${rotuloMes(b.mes)}: ${fmt(b.valor)} → ` + mesesCiclo().map((m, i) => `${rotuloMes(m)} ${fmt(vals[i])}${mesesEscolhidos.principal[i] ? "" : " (mantém)"}`).join(" · ");
        // Conversão: % → quantos a mais; quantidade → quantos % a mais.
        const unidadeTxt = d.dinheiro ? "" : " jovens";
        if (vals.some(v => v == null) || !mesesEscolhidos.principal.every(Boolean)) {
          el("pj-preencher-previa").innerHTML = `${esc(linha)}<br><span class="pj-conversao">Só os meses marcados mudam; os outros ficam como estão.</span>`;
          return;
        }
        const difMes1 = vals[0] - b.valor, difTotal = vals[3] - b.valor;
        const pctMes1 = cresc(vals[0], b.valor), pctTotal = cresc(vals[3], b.valor), pctMedio = aoMes(vals[3], b);
        const qtd = v => `${v > 0 ? "+" : ""}${d.dinheiro ? fmt(v) : Math.round(v).toLocaleString("pt-BR")}${unidadeTxt}`;
        const conversao = modo === "pct"
          ? `Isso dá <strong>${qtd(difMes1)}</strong> no 1º mês e <strong>${qtd(difTotal)}</strong> no quadrimestre (de ${fmt(b.valor)} para ${fmt(vals[3])}).`
          : modo === "qtd"
            ? `Isso é <strong>${pct(pctMes1)}</strong> no 1º mês, <strong>${pct(pctTotal)}</strong> no quadrimestre (média de ${pct(pctMedio)} ao mês).`
            : `No quadrimestre: <strong>${qtd(difTotal)}</strong> (${pct(pctTotal)}), média de ${pct(pctMedio)} ao mês.`;
        el("pj-preencher-previa").innerHTML = `${esc(linha)}<br><span class="pj-conversao">${conversao}</span>`;
      }
      function aplicarPreencher() {
        const un = alvo(), origem = el("pj-preencher-coluna").value, vals = valoresPreencher(un);
        if (ehTotal(un)) { mensagem("O total é a soma da matriz e dos polos: preencha na tabela \"matriz e polos\".", "error"); return; }
        if (!origem || !vals) { mensagem("Não dá para preencher: falta o resultado do último mês desta unidade.", "error"); return; }
        if (!mesesEscolhidos.principal.some(Boolean)) { mensagem("Marque pelo menos um mês.", "error"); return; }
        const valsCol = valoresComMeses(un, el("pj-preencher-modo").value, Number(el("pj-preencher-valor").value), mesesEscolhidos.principal, origem);
        mesesCiclo().forEach((m, i) => { if (mesesEscolhidos.principal[i] && valsCol[i] != null) edicoes.set(chaveMeta(m, un, indicador, origem), valsCol[i]); });
        renderizar();
        mensagem(`Coluna ${NOME_ORIGEM[origem]} preenchida nos meses marcados. Confira e clique em Salvar.`);
      }

      // ---------- tela
      // ---------- grade: matriz e polos lado a lado; a subsede é o total.
      function valoresPor(un, modo, n) {
        const mapa = serie(un), b = base(mapa);
        if (modo === "projecao") return projetar(mapa);
        if (!b || !Number.isFinite(n)) return null;
        return [1, 2, 3, 4].map(i => arred(modo === "pct" ? b.valor * Math.pow(1 + n / 100, i)
          : modo === "qtd" ? b.valor + n * i : b.valor + (n - b.valor) * i / 4));
      }
      // Bateu a meta? Selo com o % da meta oficial no último mês e bolinhas dos últimos 3 meses.
      function seloMeta(k, b) {
        if (!b || info().ticket) return "";
        // Soma só as unidades que têm meta oficial no mês (senão o total ficaria inflado).
        const ks = chavesDe(k), series = ks.map(x => [serie(x), metaOficial(x)]);
        const par = m => series.reduce((acc, [rs, mo]) => mo.get(m) > 0 ? [acc[0] + (rs.get(m) || 0), acc[1] + mo.get(m)] : acc, [0, 0]);
        const nivel = a => a >= 1 ? "ok" : a >= .95 ? "quase" : "abaixo";
        const pctTxt = a => `${a < 1 ? Math.min(99, Math.round(a * 100)) : Math.round(a * 100)}%`;
        const mesesMeta = [...new Set(series.flatMap(([, mo]) => [...mo.keys()].filter(m => mo.get(m) > 0)))].filter(m => m <= b.mes).sort().slice(-3);
        const bolinhas = mesesMeta.map(m => { const [r, mt] = par(m), a = r / mt; return `<i class="pj-bola ${nivel(a)}" title="${rotuloMes(m)}: ${fmt(r)} de ${fmt(mt)} (${pctTxt(a)})"></i>`; }).join("");
        const hist = bolinhas ? `<span class="pj-meta-hist" title="Meta oficial nos últimos 3 meses (passe o mouse em cada bolinha)">${bolinhas}</span>` : "";
        return seloCrescQuadri(k, b) + hist;
      }
      // Quanto CRESCEU no quadrimestre do último mês fechado (jan–abr, mai–ago, set–dez).
      function seloCrescQuadri(k, b) {
        if (!b) return "";
        // Quadrimestre do último mês fechado (o atual): do mês antes dele começar até o último mês fechado.
        // Ex.: nov/26 → 3º quadrimestre (set–dez): ago/26 → nov/26. Quando dez/26 entrar: ago/26 → dez/26.
        const [ano, mes] = b.mes.split("-").map(Number);
        const q = Math.ceil(mes / 4);
        const mm = n => String(n).padStart(2, "0");
        const fim = b.mes;
        const parcial = mes !== q * 4;
        const antes = q === 1 ? `${ano - 1}-12` : `${ano}-${mm((q - 1) * 4)}`;
        const NOMES = ["", "jan–abr", "mai–ago", "set–dez"];
        const s = serie(k), vIni = s.get(antes), vFim = s.get(fim);
        if (!(vIni > 0) || vFim == null) return "";
        const c = vFim / vIni - 1, dif = vFim - vIni;
        const cls = c > 0.0005 ? "ok" : c < -0.0005 ? "abaixo" : "quase";
        const um = Math.abs(Math.round(dif)) === 1;
        const difTxt = info().ticket ? "" : ` · ${dif >= 0 ? "+" : "−"}${fmt(Math.abs(dif))}${info().dinheiro ? "" : (info().fonte === "estagio" ? (um ? " estagiário" : " estagiários") : (um ? " jovem" : " jovens"))}`;
        return `<span class="pj-selo-meta pj-selo-quadri ${cls}" title="${q}º quadrimestre de ${ano} (${NOMES[q]}): ${rotuloMes(antes)} ${fmt(vIni)} → ${rotuloMes(fim)} ${fmt(vFim)}">${c >= 0 ? "▲" : "▼"} ${pct(c)} <small>no ${q}º quadr. (${NOMES[q]})</small><em>${rotuloMes(antes)} → ${rotuloMes(fim)}${difTxt}${parcial ? " · parcial" : ""}</em></span>`;
      }

      function renderizarGrade() {
        const painel = el("pj-polos"), un = unidade();
        if (!painel) return;
        const locais = un ? locaisDe(un) : [];
        painel.hidden = locais.length <= 1;
        // Trocar de subsede aqui mesmo (só as que têm polos).
        const subSel = el("pj-polos-unidade");
        if (subSel) {
          const comPolos = unidadesDoGrupo(estado()).filter(u => locaisDe(u).length > 1);
          subSel.replaceChildren(...comPolos.map(u => new Option(u, u)));
          if (comPolos.includes(un)) subSel.value = un;
        }
        if (painel.hidden) return;
        renderizarEscolhaMeses("polos");
        const meses = mesesCiclo(), d = info(), pode = editaveisAqui(), vis = visiveis();
        const sel = el("pj-polos-origem");
        sel.replaceChildren(...vis.map(o => new Option(NOME_ORIGEM[o] + (pode.includes(o) ? "" : " (só ver)"), o)));
        if (!vis.includes(origemGrade)) origemGrade = pode.find(o => vis.includes(o)) || vis.at(-1);
        sel.value = origemGrade;
        el("pj-polos-coluna-wrap").hidden = vis.length < 2;
        const edita = pode.includes(origemGrade);
        el("pj-polos-rapido").hidden = !edita;
        el("pj-polos-digitar-wrap").hidden = !edita;
        el("pj-polos-comparar-wrap").hidden = vis.length < 2;
        const modoDig = edita ? (el("pj-polos-digitar")?.value || "valor") : "valor";
        const outras = el("pj-polos-comparar")?.checked === false ? [] : vis.filter(o => o !== origemGrade);
        el("pj-polos-titulo").textContent = `${un}: matriz e polos`;
        const colOutras = outras.length ? "<th>Coluna</th>" : "";
        el("pj-polos-cabeca").innerHTML = `<tr><th>Local</th>${colOutras}<th>Base<br><small>último mês</small></th>${meses.map(m => `<th>${rotuloMes(m)}</th>`).join("")}<th>Crescimento<br><small>no período</small></th>${edita ? "<th>Preencher a linha</th>" : ""}</tr>`;
        const passo = modoDig === "pct" ? "0.1" : d.dinheiro ? "100" : "1";
        const celulaEdit = (k, m, i, b) => {
          const v = valorMeta(m, k, indicador, origemGrade);
          const dig = digitadoGrade.get(chaveMeta(m, k, indicador, origemGrade));
          const antes = i === 0 ? b?.valor : valorMeta(meses[i - 1], k, indicador, origemGrade);
          const mostrado = v == null ? "" : dig && dig.modo === modoDig && dig.v === v ? dig.n : modoDig === "pct" ? (antes > 0 ? Math.round((v / antes - 1) * 1000) / 10 : "")
            : modoDig === "qtd" ? (antes != null ? arred(v - antes) : "") : v;
          const res = modoDig === "valor" ? "" : `<small class="pj-res" data-pj-res>${v == null ? "" : "= " + fmt(v)}</small>`;
          return `<td class="pj-editavel"><input type="number" ${modoDig === "valor" ? 'min="0"' : ""} step="${passo}" inputmode="decimal" data-pj-chave="${esc(chaveMeta(m, k, indicador, origemGrade))}" data-pj-i="${i}" value="${mostrado}" placeholder="${modoDig === "pct" ? "%" : modoDig === "qtd" ? "+/-" : ""}" aria-label="${esc(nomeCurto(k))} ${rotuloMes(m)}">${res}</td>`;
        };
        el("pj-polos-corpo").innerHTML = locais.map(k => {
          const b = base(serie(k)), v4 = valorMeta(meses[3], k, indicador, origemGrade), g = noPeriodo(v4, b);
          const nome = esc(k === un ? `${un} (matriz)` : nomeCurto(k));
          const principal = `<tr data-pj-linha="${esc(k)}" class="${outras.length ? "pj-linha-dona" : ""}"><th scope="row"${outras.length ? ` rowspan="${outras.length + 1}"` : ""}>${nome}</th>${outras.length ? `<td class="pj-col-origem"><strong>${NOME_ORIGEM[origemGrade]}</strong></td>` : ""}
            <td>${b ? `${fmt(b.valor)} <small>${rotuloMes(b.mes)}</small>${seloMeta(k, b)}` : "—"}</td>
            ${meses.map((m, i) => edita ? celulaEdit(k, m, i, b) : `<td>${fmt(valorMeta(m, k, indicador, origemGrade))}</td>`).join("")}
            <td class="pj-polos-g ${g > 0 ? "pj-sobe" : g < 0 ? "pj-cai" : ""}">${v4 == null ? "—" : pct(g)}</td>
            ${edita ? `<td class="pj-polos-linha"><input type="number" step="0.1" data-pj-rapido placeholder="${el("pj-polos-modo").value === "pct" ? "%" : el("pj-polos-modo").value === "qtd" ? "qtd" : "valor"}" aria-label="Preencher ${esc(nomeCurto(k))}"><button type="button" class="pj-secundario" data-pj-aplicar-linha>OK</button></td>` : ""}</tr>`;
          // As outras colunas que esta pessoa pode ver, logo embaixo, só para comparar.
          const comparar = outras.map(o => {
            const vals = meses.map(m => valorMeta(m, k, indicador, o)), go = noPeriodo(vals[3], b);
            return `<tr class="pj-linha-outra"><td class="pj-col-origem">${NOME_ORIGEM[o]}</td><td></td>
              ${vals.map((v, i) => { const gi = cresc(v, i === 0 ? b?.valor : vals[i - 1]); return `<td>${fmt(v)}${v == null ? "" : `<small class="pj-cresc ${gi > 0 ? "pj-sobe" : gi < 0 ? "pj-cai" : ""}">${pct(gi)}</small>`}</td>`; }).join("")}
              <td class="${go > 0 ? "pj-sobe" : go < 0 ? "pj-cai" : ""}">${vals[3] == null ? "—" : pct(go)}</td>${edita ? "<td></td>" : ""}</tr>`;
          }).join("");
          return principal + comparar;
        }).join("");
        renderizarTotalGrade();
      }
      function renderizarTotalGrade() {
        const un = unidade(), meses = mesesCiclo(), t = TOTAL + un, b = base(serie(t)), edita = editaveisAqui().includes(origemGrade);
        const vals = meses.map(m => valorMeta(m, t, indicador, origemGrade)), g = noPeriodo(vals[3], b);
        const faltam = locaisDe(un).filter(k => meses.some(m => valorMeta(m, k, indicador, origemGrade) == null)).length;
        const comOutras = el("pj-polos-cabeca")?.textContent.includes("Coluna");
        el("pj-polos-rodape").innerHTML = `<tr><th scope="row">${esc(un)} — TOTAL</th>${comOutras ? `<td class="pj-col-origem">${NOME_ORIGEM[origemGrade]}</td>` : ""}<td>${b ? `${fmt(b.valor)}${seloMeta(t, b)}` : "—"}</td>${vals.map(v => `<td>${fmt(v)}</td>`).join("")}
          <td class="${g > 0 ? "pj-sobe" : g < 0 ? "pj-cai" : ""}">${vals[3] == null ? "—" : pct(g)}</td>${edita ? "<td></td>" : ""}</tr>`;
        el("pj-polos-aviso").textContent = faltam ? `Atenção: ${faltam} linha(s) ainda sem todos os meses — o total soma só o que já foi preenchido.` : "";
        // Atualiza o crescimento de cada linha sem redesenhar (não perde o cursor).
        el("pj-polos-corpo").querySelectorAll("tr[data-pj-linha]").forEach(tr => {
          const k = tr.dataset.pjLinha, bb = base(serie(k)), v4 = valorMeta(meses[3], k, indicador, origemGrade), gg = noPeriodo(v4, bb), td = tr.querySelector(".pj-polos-g");
          if (td) { td.textContent = v4 == null ? "—" : pct(gg); td.className = `pj-polos-g ${gg > 0 ? "pj-sobe" : gg < 0 ? "pj-cai" : ""}`; }
        });
      }
      function aplicarGrade(linhas, n) {
        const modo = el("pj-polos-modo").value, meses = mesesCiclo(), semBase = [], marcados = mesesEscolhidos.polos;
        if (!marcados.some(Boolean)) { mensagem("Marque pelo menos um mês.", "error"); return; }
        linhas.forEach(k => {
          const vals = valoresComMeses(k, modo, n, marcados, origemGrade);
          if (!vals) { semBase.push(k === unidade() ? "matriz" : nomeCurto(k)); return; }
          meses.forEach((m, i) => { if (marcados[i] && vals[i] != null) {
            const ch = chaveMeta(m, k, indicador, origemGrade);
            edicoes.set(ch, vals[i]);
            if (modo === "pct" || modo === "qtd") digitadoGrade.set(ch, { modo, n, v: vals[i] }); else digitadoGrade.delete(ch);
          } });
        });
        renderizar();
        mensagem(semBase.length ? `Sem resultado anterior para: ${semBase.join(", ")} — digite esses valores direto.` : "Preenchido. Confira e clique em Salvar.", semBase.length ? "error" : "info");
      }

      function renderizar() {
        if (!unidade()) return;
        renderizarGrade();
        renderizarPrincipal();
      }
      function renderizarPrincipal() {
        const un = alvo();
        const meses = mesesCiclo(), mapa = serie(un), oficial = metaOficial(un), d = info(), b = base(mapa);
        const proj = projetar(mapa), r = ritmo(mapa, b);
        // No total não se digita: ele é a soma da matriz e dos polos.
        const pode = ehTotal(un) || ehGrupo(un) ? [] : editaveisAqui();
        el("pj-grafico-titulo").textContent = `${ehGrupo(un) ? nomeGrupo(un) : ehTotal(un) ? `${unidade()} — total (matriz + polos)` : un} · ${d.nome}`;
        const aviso = el("pj-total-aviso");
        aviso.hidden = !ehTotal(un) && !ehGrupo(un) && !d.ticket;
        aviso.innerHTML = d.ticket
          ? `O <strong>ticket médio</strong> é o faturamento dividido pelo número de jovens, mês a mês, em cada coluna. Ele é calculado sozinho: para mudar, altere as metas de jovens ou de faturamento.${ehGrupo(un) || ehTotal(un) ? " No total, é o faturamento somado dividido pelos jovens somados." : ""}`
          : ehGrupo(un)
            ? (() => {
                const us = unidadesDoGrupo(estado()), meses = mesesCiclo();
                const preenchidas = o => us.filter(u => { const k = locaisDe(u).length > 1 ? TOTAL + u : u; return meses.every(m => valorMeta(m, k, indBase(indicador), o) != null); }).length;
                const faltam = ORIGENS.filter(o => preenchidas(o) < us.length).map(o => `${NOME_ORIGEM[o]} ${preenchidas(o)} de ${us.length}`);
                return `Este é o <strong>total consolidado</strong> de ${us.length} subsede(s)${estado() ? ` de ${NOME_ESTADO[estado()]}` : ""}, calculado sozinho. Para mudar, abra cada subsede.` +
                  (faltam.length ? ` <span class="pj-aviso">Atenção: cada coluna soma só as subsedes que já preencheram (${faltam.join(" · ")}).</span>` : "");
              })()
            : 'Este é o <strong>total da subsede</strong> (matriz + polos), calculado sozinho. Para mudar, preencha a tabela "matriz e polos" acima.';
        const dica = el("pj-corpo")?.closest("article")?.querySelector(".pj-dica");
        if (dica) dica.hidden = !pode.length;
        const obsPainel = el("pj-obs-coordenador")?.closest("article");
        if (obsPainel) obsPainel.hidden = ehGrupo(un);
        el("pj-base").innerHTML = b
          ? `Base: <strong>${fmt(b.valor)}</strong> em ${rotuloMes(b.mes)} (último resultado fechado)` +
            (b.mes !== b.esperado ? ` <span class="pj-aviso">— ainda não há resultado de ${rotuloMes(b.esperado)}; quando entrar, a base muda sozinha.</span>` : "") +
            (r != null ? ` · ritmo dos últimos 6 meses: <strong>${pct(r)}</strong> ao mês` : "")
          : "Sem resultado anterior para esta unidade neste indicador.";
        const celula = (origem, i) => {
          const m = meses[i], v = valorMeta(m, un, indicador, origem);
          const antes = i === 0 ? b?.valor : valorMeta(meses[i - 1], un, indicador, origem);
          const g = cresc(v, antes);
          const sm = `<small class="pj-cresc ${g > 0 ? "pj-sobe" : g < 0 ? "pj-cai" : ""}">${v == null ? "" : pct(g)}</small>`;
          if (pode.includes(origem)) {
            return `<td class="pj-editavel"><input type="number" min="0" step="${d.dinheiro ? 100 : 1}" inputmode="decimal"
              data-pj-chave="${esc(chaveMeta(m, un, indicador, origem))}" data-pj-i="${i}" value="${v == null ? "" : v}" aria-label="${NOME_ORIGEM[origem]} ${rotuloMes(m)}">${sm}</td>`;
          }
          return `<td>${fmt(v)}${sm}</td>`;
        };
        el("pj-cabeca").innerHTML = `<tr><th>Mês</th><th>Projeção do portal</th>${visiveis().map(o => `<th>${TITULO_ORIGEM[o]}</th>`).join("")}</tr>`;
        el("pj-corpo").innerHTML = meses.map((m, i) => {
          const gp = cresc(proj[i], i === 0 ? b?.valor : proj[i - 1]);
          return `<tr><th scope="row">${rotuloMes(m)}</th>
            <td class="pj-projecao">${fmt(proj[i])}<small class="pj-cresc">${proj[i] == null ? "" : pct(gp)}</small></td>
            ${visiveis().map(o => celula(o, meses.indexOf(m))).join("")}</tr>`;
        }).join("");
        renderizarRodape(un);
        if (!ehGrupo(un)) renderizarObservacoes(subsedeDe(un), editaveis());
        renderizarAnalise(un);
        renderizarGrafico(un, mapa, oficial, meses, proj);
        renderizarGeral();
        renderizarCobranca();
        // preencher rápido
        const sel = el("pj-preencher-coluna"), atual = sel.value;
        sel.replaceChildren(...pode.map(o => new Option(NOME_ORIGEM[o], o)));
        sel.value = pode.includes(atual) ? atual : (pode[0] || "");
        el("pj-preencher-coluna-wrap").hidden = pode.length <= 1;
        el("pj-preencher").hidden = !pode.length;
        el("pj-salvar").hidden = !editaveis().length;
        el("pj-salvar").disabled = !editaveis().length;
        atualizarPreencher();
      }

      function renderizarRodape(un) {
        const r = resumoUnidade(un);
        const linha = (rotulo, f) => `<tr><th>${rotulo}</th>${[r.projFim, ...visiveis().map(o => r[o + "Fim"])].map((v, i) => `<td>${f(v, i)}</td>`).join("")}</tr>`;
        el("pj-rodape").innerHTML =
          linha(`Crescimento no período<br><small>${rotuloMes(r.base?.mes)} → ${rotuloMes(mesesCiclo()[3])}</small>`, v => `<strong class="${noPeriodo(v, r.base) > 0 ? "pj-sobe" : noPeriodo(v, r.base) < 0 ? "pj-cai" : ""}">${pct(noPeriodo(v, r.base))}</strong>`) +
          linha("Média ao mês", v => pct(aoMes(v, r.base)));
      }

      // Acha a justificativa mesmo se a unidade foi salva com outro nome
      // (ex.: "Joinville e Itajaí" x "Joinville" / "Itajaí" / "Joinville + Itajai").
      const partesUnidade = n => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .split(/\s*(?:\+|\/|&|,|\be\b|\bfoz do\b)\s*/).map(x => x.trim()).filter(Boolean);
      function obsParecida(cic, un, origem) {
        const minhas = partesUnidade(un);
        if (!minhas.length) return null;
        const achadas = [...observacoes.values()].filter(r => r.ciclo === cic && r.origem === origem && String(r.texto || "").trim()
          && partesUnidade(r.unidade).some(x => minhas.includes(x)));
        if (!achadas.length) return null;
        achadas.sort((a, b) => String(b.atualizado_em).localeCompare(String(a.atualizado_em)));
        return achadas.length === 1 ? achadas[0]
          : { ...achadas[0], texto: achadas.map(r => `${r.unidade}: ${r.texto}`).join("\n\n") };
      }
      function renderizarObservacoes(un, pode) {
        ORIGENS.forEach(o => { const caixa = el(`pj-obs-${o}`)?.closest(".pj-obs"); if (caixa) caixa.hidden = !visiveis().includes(o); });
        visiveis().forEach(o => {
          const k = chaveObs(ciclo(), un, o), salvo = observacoes.get(k) || obsParecida(ciclo(), un, o);
          const t = el(`pj-obs-${o}`);
          t.value = edicoesObs.has(k) ? edicoesObs.get(k) : (salvo?.texto || "");
          t.readOnly = !pode.includes(o);
          t.closest(".pj-obs").classList.toggle("pj-obs-leitura", !pode.includes(o));
          t.dataset.pjChave = k;
          const quando = salvo?.atualizado_em && !Number.isNaN(new Date(salvo.atualizado_em).getTime())
            ? new Date(salvo.atualizado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "";
          el(`pj-obs-${o}-autor`).textContent = salvo ? [salvo.autor_email, quando].filter(Boolean).join(" · ") || "Salvo" : "Ainda não preenchido.";
        });
      }

      function renderizarAnalise(un) {
        const r = resumoUnidade(un), itens = [], fimMes = rotuloMes(mesesCiclo()[3]);
        if (!r.base) { el("pj-analise").innerHTML = "<li>Sem resultado anterior para esta unidade neste indicador.</li>"; return; }
        itens.push(`O ponto de partida é o resultado de <strong>${rotuloMes(r.base.mes)}: ${fmt(r.base.valor)}</strong>.` +
          (r.ritmo != null ? ` Nos últimos 6 meses a unidade variou em média <strong>${pct(r.ritmo)} ao mês</strong>.` : ""));
        if (r.projFim != null) itens.push(`Mantendo esse ritmo, a projeção do portal chega a <strong>${fmt(r.projFim)}</strong> em ${fimMes} (${pct(noPeriodo(r.projFim, r.base))} no período).`);
        ORIGENS.forEach(o => {
          const v = r[o + "Fim"];
          if (v == null) return;
          const vsProj = cresc(v, r.projFim);
          const leitura = vsProj == null ? "" : vsProj > 0.05 ? ` Fica ${pct(vsProj)} acima da projeção: <em>vai exigir esforço extra</em>.`
            : vsProj < -0.05 ? ` Fica ${pct(vsProj).replace("-", "")} abaixo da projeção: <em>meta conservadora</em>.`
            : " Está <em>alinhada à projeção do portal</em>.";
          if (!visiveis().includes(o)) return;
          itens.push(`<strong>${NOME_ORIGEM[o]}:</strong> chega a ${fmt(v)} em ${fimMes} — <strong>${pct(noPeriodo(v, r.base))}</strong> no período (média de ${pct(aoMes(v, r.base))} ao mês).${leitura}`);
        });
        if (r.coordenadorFim != null && r.superintendenciaFim != null) {
          const dif = cresc(r.coordenadorFim, r.superintendenciaFim);
          itens.push(Math.abs(dif) < 0.01
            ? "Coordenador e superintendência sugeriram praticamente a mesma meta."
            : `O coordenador está <strong>${pct(Math.abs(dif)).replace("+", "")}</strong> ${dif > 0 ? "acima" : "abaixo"} da superintendência em ${fimMes} (${fmt(Math.abs(r.coordenadorFim - r.superintendenciaFim))} de diferença). ${dif > 0 ? "O coordenador está mais otimista." : "A superintendência está mais otimista."}`);
        }
        if (r.finalFim != null && r.coordenadorFim != null && r.superintendenciaFim != null) {
          const dc = Math.abs(r.finalFim - r.coordenadorFim), ds = Math.abs(r.finalFim - r.superintendenciaFim);
          const entre = (r.finalFim - r.coordenadorFim) * (r.finalFim - r.superintendenciaFim) <= 0;
          itens.push(`A meta final do Sr. Francisco ficou ${entre ? "entre as duas sugestões" : r.finalFim > Math.max(r.coordenadorFim, r.superintendenciaFim) ? "acima das duas sugestões" : "abaixo das duas sugestões"}, mais perto da sugestão ${dc <= ds ? "do coordenador" : "da superintendência"} (${pct(cresc(r.finalFim, r.coordenadorFim))} vs coordenador, ${pct(cresc(r.finalFim, r.superintendenciaFim))} vs superintendência).`);
        }
        const faltam = visiveis().filter(o => r[o] == null).map(o => NOME_ORIGEM[o]);
        if (faltam.length) itens.push(`Ainda falta preencher os 4 meses: ${faltam.join(", ")}.`);
        el("pj-analise").innerHTML = itens.map(t => `<li>${t}</li>`).join("");
      }

      function renderizarGrafico(un, mapa, oficial, meses, proj) {
        if (!window.Chart || !el("pj-grafico")) return;
        const b = base(mapa);
        const inicio = addMes(meses[0], -12);
        const hist = []; for (let m = inicio; m < meses[0]; m = addMes(m, 1)) hist.push(m);
        const labels = [...hist, ...meses].map(rotuloMes);
        const ponte = arr => hist.map(m => b && m === b.mes ? b.valor : null).concat(arr);
        const futuro = origem => ponte(meses.map(m => valorMeta(m, un, indicador, origem)));
        const d = info();
        // Número curto em cima de cada ponto (R$ em mil para caber).
        const curto = v => d.ticket ? fmt(v) : d.dinheiro
          ? (v >= 1e6 ? `R$ ${(v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi` : `R$ ${(v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`)
          : Math.round(v).toLocaleString("pt-BR");
        const nHist = hist.length;
        // Mostra o número só nos meses que pertencem à linha (não repete o ponto da base nas linhas futuras).
        const rotulo = (cor, align, soFuturo) => ({
          display: ctx => ctx.dataset.data[ctx.dataIndex] != null && (!soFuturo || ctx.dataIndex >= nHist) ? "auto" : false,
          align, anchor: align === "bottom" ? "start" : "end", offset: 4, clamp: true,
          color: cor, font: { weight: "700", size: 10 }, formatter: v => curto(v),
          backgroundColor: "rgba(255,255,255,.85)", borderRadius: 4, padding: { top: 1, bottom: 1, left: 3, right: 3 }
        });
        // Realizado: ponto verde quando bateu a meta oficial do mês, vermelho quando ficou abaixo.
        const real = hist.map(m => mapa.get(m) ?? null).concat(meses.map(() => null));
        const metaH = hist.map(m => oficial.get(m) || null).concat(meses.map(() => null));
        const corPonto = real.map((v, i) => v == null || metaH[i] == null ? "#14304f" : v >= metaH[i] ? "#1f9d6b" : v >= metaH[i] * .95 ? "#e29a2d" : "#d6574f");
        const gradiente = ctx => { const a = ctx.chart.chartArea; if (!a) return "#14304f14"; const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom); g.addColorStop(0, "#14304f2e"); g.addColorStop(1, "#14304f00"); return g; };
        // Faixa clarinha nos meses planejados + linha "hoje".
        const faixaFutura = { id: "faixaFutura", beforeDatasetsDraw(chart) {
          const { ctx, chartArea: a, scales: { x } } = chart; if (!a || !x) return;
          const x0 = (x.getPixelForValue(nHist - 1) + x.getPixelForValue(nHist)) / 2;
          ctx.save(); ctx.fillStyle = "#f3f7fc"; ctx.fillRect(x0, a.top, a.right - x0, a.bottom - a.top);
          ctx.strokeStyle = "#c5d3e4"; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(x0, a.top); ctx.lineTo(x0, a.bottom); ctx.stroke();
          ctx.setLineDash([]); ctx.fillStyle = "#6b7a8f"; ctx.font = "700 10.5px Manrope, Arial, sans-serif"; ctx.textAlign = "left";
          ctx.fillText("META DO QUADRIMESTRE", x0 + 8, a.top + 12); ctx.textAlign = "right"; ctx.fillText("REALIZADO × META OFICIAL", x0 - 8, a.top + 12);
          ctx.restore();
        } };
        const pill = cor => ({ backgroundColor: "#ffffff", borderColor: cor + "66", borderWidth: 1, borderRadius: 6, padding: { top: 2, bottom: 2, left: 5, right: 5 } });
        grafico?.destroy?.();
        grafico = new Chart(el("pj-grafico"), {
          type: "line",
          plugins: [faixaFutura],
          data: { labels, datasets: [
            { label: "Realizado", data: real, borderColor: "#14304f", borderWidth: 3, backgroundColor: gradiente, fill: "start", tension: .35, cubicInterpolationMode: "monotone",
              pointRadius: 4.5, pointHoverRadius: 7, pointBackgroundColor: corPonto, pointBorderColor: "#fff", pointBorderWidth: 2, spanGaps: true,
              datalabels: { ...rotulo("#14304f", "top", false), ...pill("#14304f"), font: { weight: "800", size: 10.5 } } },
            { label: "Meta oficial", data: metaH, borderColor: "#c2413b", borderWidth: 2, borderDash: [6, 4], pointRadius: 3, pointStyle: "rectRot", pointBackgroundColor: "#c2413b",
              tension: .35, cubicInterpolationMode: "monotone", spanGaps: true,
              datalabels: { display: ctx => ctx.dataset.data[ctx.dataIndex] != null ? "auto" : false, align: "bottom", anchor: "start", offset: 6, clamp: true, color: "#c2413b", font: { weight: "700", size: 9.5 }, formatter: v => curto(v) } },
            { label: "Projeção do portal", data: ponte(proj), borderColor: "#8a97a8", borderWidth: 2, borderDash: [2, 4], pointRadius: 3, pointBackgroundColor: "#8a97a8", tension: .35, cubicInterpolationMode: "monotone", spanGaps: true, datalabels: rotulo("#5b6b80", "bottom", true) },
            { label: "Coordenador", data: futuro("coordenador"), borderColor: "#245b91", borderWidth: 2.5, pointRadius: 4, pointBackgroundColor: "#fff", pointBorderWidth: 2, tension: .35, cubicInterpolationMode: "monotone", spanGaps: true, datalabels: { ...rotulo("#245b91", "top", true), ...pill("#245b91") }, origem: "coordenador" },
            { label: "Coord. Captação", data: futuro("captacao"), borderColor: "#7c3aed", borderWidth: 2.5, pointRadius: 4, pointBackgroundColor: "#fff", pointBorderWidth: 2, tension: .35, cubicInterpolationMode: "monotone", spanGaps: true, datalabels: { ...rotulo("#5b21b6", "top", true), ...pill("#7c3aed") }, origem: "captacao" },
            { label: "Superintendência", data: futuro("superintendencia"), borderColor: "#d97706", borderWidth: 2.5, pointRadius: 4, pointBackgroundColor: "#fff", pointBorderWidth: 2, tension: .35, cubicInterpolationMode: "monotone", spanGaps: true, datalabels: { ...rotulo("#b45309", "top", true), ...pill("#d97706") }, origem: "superintendencia" },
            { label: "Presidência (final)", data: futuro("final"), borderColor: "#16835b", borderWidth: 3.5, pointRadius: 5, pointBackgroundColor: "#fff", pointBorderWidth: 2.5, tension: .35, cubicInterpolationMode: "monotone", spanGaps: true, datalabels: { ...rotulo("#16835b", "top", true), ...pill("#16835b") }, origem: "final" }
          ].filter(x => !x.origem || visiveis().includes(x.origem)) },
          options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
            layout: { padding: { top: 30, right: 22, left: 10 } },
            plugins: {
              legend: { position: "bottom", labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8, padding: 16, color: "#34445a", font: { size: 12, weight: "600" } } },
              tooltip: { backgroundColor: "#102744", padding: 12, cornerRadius: 8,
                callbacks: { label: ctx => ctx.raw == null ? null : ` ${ctx.dataset.label}: ${fmt(ctx.raw)}`,
                  afterBody: items => { const i = items[0]?.dataIndex; const r = real[i], mt = metaH[i]; return r != null && mt ? `${r >= mt ? "✓ Bateu" : "✗ Abaixo da"} meta: ${Math.round(r / mt * 1000) / 10}%` : ""; } } } },
            scales: { y: { display: false, beginAtZero: false, grace: "16%" },
              x: { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkip: false, color: "#5b6b80", font: { weight: "700", size: 11 } } } } }
        });
      }

      function unidadesPermitidas(ind = indicador) {
        // Lista oficial + unidades que só existem nos dados deste indicador (ex.: Central de Atendimento, só no Estágio).
        // "Polos Curitiba" não entra: os polos já aparecem dentro de Curitiba.
        // Aprendiz: "Polos Curitiba" já aparece detalhado dentro de Curitiba. Estágio: fica como unidade própria.
        const fonte = info(ind).fonte, tiraPolos = fonte === "aprendiz";
        const foraDaLista = u => (tiraPolos && /^polos\b/i.test(normalize(u))) || /central de atendimento/i.test(normalize(u));
        const extras = historico.filter(r => r.fonte === fonte).map(r => subsedeDe(r.unidade)).filter(Boolean)
          .filter(u => !(tiraPolos && /^polos\b/i.test(normalize(u))));
        const oficiais = listaSubsedesRelatorio().filter(u => !foraDaLista(u)), vistos = new Set(oficiais.map(normalize));
        const todas = [...oficiais];
        extras.forEach(u => { if (!vistos.has(normalize(u))) { vistos.add(normalize(u)); todas.push(u); } });
        todas.sort((a, b) => a.localeCompare(b, "pt-BR"));
        if (papel !== "coordenador") return todas;
        // Coordenador cadastrado na Administração: só as unidades marcadas para ele.
        if (unidadesCoordenador) return todas.filter(u => unidadesCoordenador.some(x => normalize(x) === normalize(u)));
        const minhas = new Set((currentAccess.subsedes || []).map(unidadeProjecao).filter(Boolean));
        historico.forEach(r => minhas.add(r.unidade));
        return todas.filter(u => minhas.has(u));
      }

      function preencherUnidades() {
        const todas = unidadesPermitidas();
        // Estados que existem nas unidades liberadas.
        const eSel = el("pj-estado");
        if (eSel) {
          const atualE = eSel.value, ufs = ["PR", "SC", "EAD"].filter(uf => todas.some(u => estadoDe(u) === uf));
          eSel.replaceChildren(new Option("Todos", ""), ...ufs.map(uf => new Option(NOME_ESTADO[uf], uf)));
          eSel.value = ufs.includes(atualE) ? atualE : "";
          eSel.closest("label").hidden = ufs.length < 2;
        }
        const sel = el("pj-unidade"), atual = sel.value, uns = todas.filter(u => !estado() || estadoDe(u) === estado());
        const opcoes = uns.map(u => new Option(u, u));
        if (uns.length > 1) opcoes.unshift(new Option(estado() ? `★ Total ${NOME_ESTADO[estado()]}` : "★ Todas as subsedes (total)", OPCAO_GRUPO));
        sel.replaceChildren(...opcoes);
        const valores = opcoes.map(o => o.value);
        sel.value = valores.includes(atual) ? atual : (uns[0] || "");
        return uns;
      }

      // ===== Alerta: quem ainda não preencheu (para cobrar) =====
      const IND_COBRANCA = ["aprendiz_jovens", "aprendiz_faturamento", "estagio_jovens", "estagio_faturamento"];
      const origensCobranca = () => papel === "superintendencia" ? ["coordenador", "captacao"]
        : papel === "admin" || papel === "francisco" ? ["coordenador", "captacao", "superintendencia"] : [];
      const origemCobranca = () => { const v = el("pj-cobranca-origem")?.value; return origensCobranca().includes(v) ? v : origensCobranca()[0]; };
      const nomeCiclo = () => el("pj-ciclo")?.selectedOptions?.[0]?.textContent || rotuloMes(ciclo());
      function pendenciasCobranca(origem) {
        const meses = mesesCiclo(), porSub = new Map();
        IND_COBRANCA.forEach(ind => unidadesDoGrupo(estado(), ind).forEach(u => {
          const locais = locaisDe(u, ind);
          let total = 0, feitos = 0; const faltas = [];
          locais.forEach(k => {
            const vazios = meses.filter(m => valorMeta(m, k, ind, origem) == null);
            total += meses.length; feitos += meses.length - vazios.length;
            if (vazios.length) faltas.push({ local: locais.length > 1 ? (k.includes(SEP) ? `polo ${k.split(SEP)[1]}` : "matriz") : "", meses: vazios.length === meses.length ? "todos os meses" : vazios.map(rotuloMes).join(", ") });
          });
          if (!porSub.has(u)) porSub.set(u, { u, total: 0, feitos: 0, itens: [] });
          const r = porSub.get(u); r.total += total; r.feitos += feitos;
          if (faltas.length) r.itens.push({ ind, faltas });
        }));
        return [...porSub.values()].map(r => {
          const obs = observacoes.get(chaveObs(ciclo(), r.u, origem)) || obsParecida(ciclo(), r.u, origem);
          const semTexto = !String(obs?.texto || "").trim();
          let quem = null;
          metas.forEach(x => { if (x.origem === origem && subsedeDe(x.unidade) === r.u && meses.includes(String(x.mes).slice(0, 7)) && (!quem || String(x.atualizado_em) > String(quem.atualizado_em))) quem = x; });
          const situacao = !r.itens.length && !semTexto ? "ok" : r.feitos === 0 ? "nada" : "parcial";
          return { ...r, semTexto, quem, situacao };
        }).sort((a, b) => ({ nada: 0, parcial: 1, ok: 2 })[a.situacao] - ({ nada: 0, parcial: 1, ok: 2 })[b.situacao] || a.u.localeCompare(b.u, "pt-BR"));
      }
      const textoPendencia = r => r.situacao === "nada" ? "ainda não começou"
        : [...r.itens.map(i => `${info(i.ind).nome} (${i.faltas.map(f => (f.local ? f.local + ": " : "") + f.meses).join("; ")})`), r.semTexto ? "falta a justificativa (Por que essa meta?)" : ""].filter(Boolean).join(" · ");
      const mensagemCobranca = (lista, origem) => `Olá! Projeção de meta — ${nomeCiclo()} (${rotuloMes(mesesCiclo()[0])} a ${rotuloMes(mesesCiclo()[3])}), coluna ${NOME_ORIGEM[origem]}.\nAinda falta preencher:\n` +
        lista.map(r => `• ${r.u}: ${textoPendencia(r)}`).join("\n") +
        `\n\nÉ só entrar no Portal BI → Projeção de meta, escolher a subsede, preencher os 4 meses e a justificativa e clicar em Salvar. Obrigado!`;
      async function copiarTexto(t) {
        try { await navigator.clipboard.writeText(t); mensagem("Mensagem copiada! É só colar no WhatsApp.", "success"); }
        catch { window.prompt("Copie o texto abaixo:", t); }
      }
      function renderizarCobranca() {
        const art = el("pj-cobranca"); if (!art) return;
        const origens = origensCobranca();
        if (!origens.length || unidadesPermitidas().length < 2) { art.hidden = true; return; }
        const sel = el("pj-cobranca-origem"), atual = origemCobranca();
        if (sel.options.length !== origens.length) sel.replaceChildren(...origens.map(o => new Option(NOME_ORIGEM[o], o)));
        sel.value = atual; sel.closest("label").hidden = origens.length < 2;
        const origem = atual, lista = pendenciasCobranca(origem), faltam = lista.filter(r => r.situacao !== "ok"), ok = lista.length - faltam.length;
        art.hidden = false;
        art.classList.toggle("pj-cobranca-ok", !faltam.length);
        el("pj-cobranca-titulo").textContent = faltam.length ? `🔔 ${faltam.length} subsede${faltam.length > 1 ? "s" : ""} ainda não ${faltam.length > 1 ? "preencheram" : "preencheu"}` : "✅ Todas as subsedes preencheram";
        el("pj-cobranca-legenda").textContent = `${nomeCiclo()} · coluna ${NOME_ORIGEM[origem]} · ${ok} de ${lista.length} completas (4 meses de todos os indicadores + justificativa). Conta só o que já foi salvo.`;
        el("pj-cobranca-copiar").hidden = !faltam.length;
        const quando = q => q ? `${q.autor_email || ""}${q.atualizado_em ? " · " + new Date(q.atualizado_em).toLocaleDateString("pt-BR") : ""}` : "";
        const card = r => `<li class="pj-cob-item ${r.situacao}">
            <div class="pj-cob-cab"><button type="button" class="pj-cob-nome" data-pj-cob-abrir="${esc(r.u)}" title="Abrir esta subsede">${esc(r.u)}</button>
              <span class="pj-situacao ${r.situacao === "ok" ? "ok" : r.situacao === "parcial" ? "aguardando" : ""}">${r.situacao === "ok" ? "Completa" : r.situacao === "nada" ? "Não começou" : `${Math.round(r.feitos / Math.max(1, r.total) * 100)}% preenchido`}</span>
              ${r.situacao !== "ok" ? `<button type="button" class="pj-cob-copiar" data-pj-cob-copiar="${esc(r.u)}" title="Copiar cobrança só desta subsede">📋</button>` : ""}</div>
            ${r.situacao === "parcial" ? `<p>${esc(textoPendencia(r))}</p>` : ""}
            ${r.quem && quando(r.quem) ? `<small>Último a salvar: ${esc(quando(r.quem))}</small>` : r.situacao === "nada" ? "<small>Ninguém salvou nada ainda.</small>" : ""}</li>`;
        el("pj-cobranca-lista").innerHTML = (faltam.length ? `<ul class="pj-cob-lista">${faltam.map(card).join("")}</ul>` : "") +
          (ok ? `<details class="pj-cob-ok"><summary>Ver as ${ok} completa${ok > 1 ? "s" : ""}</summary><ul class="pj-cob-lista">${lista.filter(r => r.situacao === "ok").map(card).join("")}</ul></details>` : "");
        art._lista = lista; art._origem = origem;
      }

      function renderizarGeral() {
        const d = info(), fimMes = rotuloMes(mesesCiclo()[3]), vis = visiveis(), ultima = vis.at(-1);
        el("pj-geral-cabeca").innerHTML = `<tr><th>Unidade</th><th>Base (último mês)</th><th>Projeção do portal</th>${vis.map(o => `<th>${NOME_ORIGEM[o]}</th>`).join("")}<th>Crescimento (${NOME_ORIGEM[ultima]})</th><th>Situação</th></tr>`;
        el("pj-geral-legenda").textContent = `${d.nome}: valores de ${fimMes} (fim do período) e crescimento da meta final sobre a base. Clique numa linha para abrir a unidade.`;
        const linhaGeral = (un, k, filho) => {
          const r = resumoUnidade(k);
          let situacao = r.final ? "Definida" : r.coordenador && r.superintendencia ? "Aguardando Sr. Francisco"
            : `Falta ${[!r.coordenador ? "coordenador" : "", !r.superintendencia ? "superintendência" : ""].filter(Boolean).join(" e ")}`;
          if (ehGrupo(k)) {
            const us = unidadesDoGrupo(k.slice(GRUPO.length)), ok = us.filter(u => resumoUnidade(locaisDe(u).length > 1 ? TOTAL + u : u).final).length;
            situacao = ok === us.length ? "Definida" : `${ok} de ${us.length} definidas`;
          }
          if (papel === "coordenador" || !papel) situacao = r.coordenador ? "Preenchida" : "Falta preencher";
          else if (papel === "captacao") situacao = r.captacao ? "Preenchida" : "Falta preencher";
          else if (papel === "superintendencia") situacao = r.coordenador && r.superintendencia ? "Preenchida" : `Falta ${[!r.coordenador ? "coordenador" : "", !r.superintendencia ? "superintendência" : ""].filter(Boolean).join(" e ")}`;
          const g = noPeriodo(r[ultima + "Fim"], r.base);
          return `<tr data-pj-unidade="${esc(un)}" data-pj-local="${esc(k)}" class="${k === alvo() ? "pj-selecionada" : ""} ${filho ? "pj-linha-polo" : ""}">
            <td>${filho ? `↳ ${esc(nomeCurto(k))}${k.includes(SEP) ? "" : " (matriz)"}` : ehGrupo(k) ? `<strong>★ ${esc(nomeGrupo(k))}</strong>` : `<strong>${esc(un)}${ehTotal(k) ? " — total" : ""}</strong>`}</td><td>${r.base ? `${fmt(r.base.valor)} <small>${rotuloMes(r.base.mes)}</small>${seloMeta(k, r.base)}` : "—"}</td><td>${fmt(r.projFim)}</td>
            ${vis.map(o => `<td>${o === ultima ? `<strong>${fmt(r[o + "Fim"])}</strong>` : fmt(r[o + "Fim"])}</td>`).join("")}
            <td class="${g > 0 ? "pj-sobe" : g < 0 ? "pj-cai" : ""}">${pct(g)}</td>
            <td><span class="pj-situacao ${situacao === "Definida" || situacao === "Preenchida" ? "ok" : situacao.startsWith("Aguardando") ? "aguardando" : "falta"}">${esc(situacao)}</span></td></tr>`;
        };
        const uns = unidadesDoGrupo(estado());
        el("pj-geral-corpo").innerHTML = (uns.length > 1 ? linhaGeral(OPCAO_GRUPO, GRUPO + estado(), false).replace("<tr ", '<tr data-pj-grupo="1" ') : "") + uns.map(un => {
          const locais = locaisDe(un);
          return locais.length > 1 ? [linhaGeral(un, TOTAL + un, false), ...locais.map(k => linhaGeral(un, k, true))].join("") : linhaGeral(un, un, false);
        }).join("") || `<tr><td colspan="${vis.length + 5}">Nenhuma unidade disponível.</td></tr>`;
      }

      function exportar() {
        const abas = Object.keys(INDICADORES).map(ind => {
          const linhas = [];
          const uns = unidadesDoGrupo(estado(), ind);
          [...(uns.length > 1 ? [GRUPO + estado()] : []), ...uns.flatMap(u => { const l = locaisDe(u, ind); return l.length > 1 ? [TOTAL + u, ...l] : l; })].forEach(un => {
            const mapa = serie(un, ind), b = base(mapa), proj = projetar(mapa, ind);
            mesesCiclo().forEach((m, i) => {
              const ult = visiveis().at(-1), f = valorMeta(m, un, ind, ult), fAntes = i === 0 ? b?.valor : valorMeta(mesesCiclo()[i - 1], un, ind, ult);
              linhas.push([ehGrupo(un) ? nomeGrupo(un).toUpperCase() : ehTotal(un) ? `${subsedeDe(un)} — total (matriz + polos)` : un.includes(SEP) ? `${subsedeDe(un)} — polo ${un.split(SEP)[1]}` : un, rotuloMes(m), b ? rotuloMes(b.mes) : "", b?.valor ?? null, proj[i],
                ...visiveis().map(o => valorMeta(m, un, ind, o)), cresc(f, fAntes)]);
            });
          });
          const tipo = INDICADORES[ind].dinheiro ? "moeda" : "inteiro";
          return { nome: INDICADORES[ind].nome.replace(" · ", " - "), titulo: `Projeção de meta — ${INDICADORES[ind].nome} — ${rotuloMes(mesesCiclo()[0])} a ${rotuloMes(mesesCiclo()[3])}`,
            colunas: [{ titulo: "Unidade" }, { titulo: "Mês" }, { titulo: "Mês da base" }, { titulo: "Base", tipo }, { titulo: "Projeção do portal", tipo },
              ...visiveis().map(o => ({ titulo: TITULO_ORIGEM[o], tipo })), { titulo: `${NOME_ORIGEM[visiveis().at(-1)]}: crescimento sobre o mês anterior`, tipo: "pct" }], linhas };
        });
        const obs = { nome: "Observações", titulo: `Justificativas — ${rotuloMes(ciclo())} a ${rotuloMes(addMes(ciclo(), 3))}`, colunas: [{ titulo: "Unidade" }, { titulo: "Quem" }, { titulo: "Observação" }, { titulo: "Autor" }],
          linhas: unidadesPermitidas().flatMap(un => visiveis().map(o => { const x = observacoes.get(chaveObs(ciclo(), un, o)); return x ? [un, NOME_ORIGEM[o], x.texto, x.autor_email] : null; }).filter(Boolean)) };
        baixarExcel(`projecao-de-meta-${ciclo()}.xlsx`, [...abas, obs]);
      }

      async function carregar() {
        mensagem("Carregando…");
        try {
          const [h, m, o] = await Promise.all([
            sb.rpc("portal_projecao_historico"),
            sb.from("projecao_metas").select("*"),
            sb.from("projecao_observacoes").select("*")
          ]);
          const erro = h.error || m.error || o.error;
          if (erro) throw erro;
          cacheSoma.clear();
          historico = (h.data || []).map(r => {
            const [sub, polo] = String(r.unidade || "").split(SEP);
            const un = unidadeProjecao(sub) || sub;
            return { ...r, unidade: polo ? `${un}${SEP}${polo}` : un };
          });
          metas = new Map((m.data || []).map(r => [chaveMeta(r.mes, r.unidade, r.indicador, r.origem), r]));
          observacoes = new Map((o.data || []).map(r => [chaveObs(r.ciclo, r.unidade, r.origem), r]));
          // Só mostra os indicadores (Aprendiz / Estágio) que têm unidade liberada para este login.
          // Ex.: coordenadora só da Central de Atendimento → só vê Estágio.
          const comUnidade = Object.keys(INDICADORES).filter(k => unidadesPermitidas(k).length);
          document.querySelectorAll("[data-pj-indicador]").forEach(b => { b.hidden = comUnidade.length > 0 && !comUnidade.includes(b.dataset.pjIndicador); });
          if (comUnidade.length && !comUnidade.includes(indicador)) {
            indicador = comUnidade.find(k => !INDICADORES[k].ticket) || comUnidade[0];
            document.querySelectorAll("[data-pj-indicador]").forEach(x => x.classList.toggle("ativo", x.dataset.pjIndicador === indicador));
          }
          const uns = preencherUnidades();
          const cSel = el("pj-ciclo"), cAtual = cSel.value;
          // Períodos = quadrimestres do ano atual e do próximo (e os que já têm sugestões).
          const ano = Number(mesHoje().slice(0, 4));
          const lista = [...new Set([ano, ano + 1].flatMap(a => [`${a}-01`, `${a}-05`, `${a}-09`])
            .concat([...observacoes.values()].map(x => inicioQuadrimestre(x.ciclo))))].sort();
          cSel.replaceChildren(...lista.map(c => new Option(`${nomeQuadrimestre(c)} (${rotuloMes(c)} a ${rotuloMes(addMes(c, 3))})`, c)));
          // Padrão: o próximo quadrimestre que ainda não começou.
          const proximo = lista.find(c => c > mesHoje()) || lista.at(-1);
          cSel.value = lista.includes(cAtual) ? cAtual : proximo;
          mensagem(uns.length ? "" : "Nenhuma unidade liberada para você. Peça ao administrador.", uns.length ? "info" : "error");
          renderizar();
        } catch (error) {
          mensagem(/does not exist|schema cache|Could not find/i.test(error?.message || "")
            ? "A Projeção de meta ainda não foi instalada: rode o arquivo projecao.sql no Supabase."
            : `Não foi possível carregar a projeção: ${friendlyError(error)}`, "error");
        }
      }

      async function salvar() {
        const botao = el("pj-salvar"), pode = editaveis();
        const linhas = [], apagar = [];
        edicoes.forEach((v, k) => {
          const [mes, un, ind, origem] = k.split("|");
          if (!pode.includes(origem)) return;
          if (v == null || v === "") apagar.push({ mes, unidade: un, indicador: ind, origem });
          else linhas.push({ mes, unidade: un, indicador: ind, origem, valor: Number(v) });
        });
        const obs = [];
        edicoesObs.forEach((texto, k) => { const [cic, un, origem] = k.split("|"); if (pode.includes(origem)) obs.push({ ciclo: cic, unidade: un, origem, texto }); });
        if (!linhas.length && !apagar.length && !obs.length) { mensagem("Nada novo para salvar."); return; }
        if (linhas.some(l => !(l.valor >= 0))) { mensagem("Confira os valores: use só números positivos.", "error"); return; }
        setLoading(botao, true, "Salvando…");
        try {
          if (linhas.length) { const { error } = await sb.from("projecao_metas").upsert(linhas, { onConflict: "mes,unidade,indicador,origem" }); if (error) throw error; }
          for (const a of apagar) {
            const { error } = await sb.from("projecao_metas").delete().eq("mes", a.mes).eq("unidade", a.unidade).eq("indicador", a.indicador).eq("origem", a.origem);
            if (error) throw error;
          }
          if (obs.length) { const { error } = await sb.from("projecao_observacoes").upsert(obs, { onConflict: "ciclo,unidade,origem" }); if (error) throw error; }
          edicoes.clear(); edicoesObs.clear();
          await carregar();
          mensagem(`Salvo: ${linhas.length + apagar.length} valor(es)${obs.length ? " e a observação" : ""}.`, "success");
        } catch (error) {
          mensagem(/row-level security/i.test(error?.message || "")
            ? "Você não tem permissão para salvar nesta unidade ou nesta coluna."
            : `Não foi possível salvar: ${friendlyError(error)}`, "error");
        } finally {
          setLoading(botao, false);
        }
      }

      async function configurar() {
        const section = el("projecao-section"), nav = el("projecao-nav-link");
        if (!section || !nav || !currentUser) return;
        papel = null;
        if (currentProfile?.role === "admin") papel = "admin";
        else {
          const { data } = await sb.from("projecao_papeis").select("*").eq("user_id", currentUser.id).maybeSingle().then(r => r, () => ({ data: null }));
          if (data?.papel) { papel = data.papel; unidadesCoordenador = data.papel === "coordenador" ? (data.unidades || []) : null; }
          // Coordenador (supervisor) só entra se o admin liberou o módulo "Projeção de meta".
          else if (currentProfile?.role === "supervisor" && moduloPermitido("projecao_metas")) papel = "coordenador";
        }
        section.hidden = !papel;
        nav.hidden = !papel;
        if (!papel) return;
        el("pj-papel").textContent = { admin: "Você: administrador (pode preencher tudo)", superintendencia: "Você: superintendência — vê também as colunas do coordenador e da captação", francisco: "Você: Sr. Francisco — meta final", captacao: "Você: Coordenação Captação — preenche a sua coluna e vê as do coordenador e da superintendência",
          coordenador: "Você: coordenador — preenche a sua coluna" }[papel];
        if (iniciado) return;
        iniciado = true;
        el("pj-unidade").addEventListener("change", renderizar);
        el("pj-estado")?.addEventListener("change", () => { preencherUnidades(); renderizar(); });
        el("pj-polos-origem").addEventListener("change", e => { origemGrade = e.target.value; renderizarGrade(); });
        el("pj-polos-digitar").addEventListener("change", () => {
          // O "Preencher rápido" acompanha o jeito de digitar: % → crescer %, quantidade → crescer quantidade.
          const dig = el("pj-polos-digitar").value, modo = el("pj-polos-modo");
          if (dig === "pct" || dig === "qtd") {
            modo.value = dig;
            if (dig === "pct" && Number(el("pj-polos-valor").value) >= 50) el("pj-polos-valor").value = 2;
            modo.dispatchEvent(new Event("change"));
          }
          renderizarGrade();
        });
        // Limpar tudo: apaga os valores desta tabela (matriz e polos, os 4 meses, nesta coluna)
        // e volta a marcar todos os meses. Só vale de verdade depois de clicar em Salvar.
        el("pj-polos-limpar").addEventListener("click", () => {
          const un = unidade();
          if (!un) return;
          if (!window.confirm(`Limpar todos os valores de ${un} (matriz e polos, ${mesesCiclo().map(rotuloMes).join(", ")})?\n\nNada é apagado de verdade até você clicar em Salvar.`)) return;
          locaisDe(un).forEach(k => mesesCiclo().forEach(m => edicoes.set(chaveMeta(m, k, indicador, origemGrade), "")));
          mesesEscolhidos.polos = [true, true, true, true];
          renderizarEscolhaMeses("polos");
          el("pj-polos-corpo").querySelectorAll("[data-pj-rapido]").forEach(i => { i.value = ""; });
          renderizar();
          mensagem("Tabela limpa. Preencha de novo e clique em Salvar (se sair sem salvar, os valores antigos continuam).", "info");
        });
        el("pj-polos-comparar").addEventListener("change", renderizarGrade);
        el("pj-polos-unidade").addEventListener("change", e => { el("pj-unidade").value = e.target.value; renderizar(); });
        el("pj-polos-modo").addEventListener("change", () => {
          const modo = el("pj-polos-modo").value, d = info();
          el("pj-polos-valor-wrap").hidden = modo === "projecao";
          el("pj-polos-rotulo").textContent = modo === "pct" ? "% ao mês" : modo === "qtd" ? (d.dinheiro ? "R$ a mais por mês" : "Jovens a mais por mês") : `Valor em ${rotuloMes(mesesCiclo()[3])}`;
          el("pj-polos-corpo").querySelectorAll("[data-pj-rapido]").forEach(i => { i.placeholder = modo === "pct" ? "%" : modo === "qtd" ? "qtd" : "valor"; });
          // E o contrário: escolheu "Crescer uma quantidade" (ou %) aqui → a tabela também passa a mostrar assim.
          const dig = el("pj-polos-digitar");
          if (dig && (modo === "pct" || modo === "qtd") && dig.value !== modo && !el("pj-polos-digitar-wrap").hidden) { dig.value = modo; renderizarGrade(); }
        });
        el("pj-polos-aplicar").addEventListener("click", () => aplicarGrade(locaisDe(unidade()), Number(el("pj-polos-valor").value)));
        el("pj-polos-corpo").addEventListener("click", e => {
          const b = e.target.closest("[data-pj-aplicar-linha]");
          if (!b) return;
          const tr = b.closest("tr"), inp = tr.querySelector("[data-pj-rapido]");
          const modo = el("pj-polos-modo").value;
          if (modo !== "projecao" && inp.value === "") { inp.focus(); return; }
          aplicarGrade([tr.dataset.pjLinha], Number(inp.value));
        });
        el("pj-polos-corpo").addEventListener("input", e => {
          const k = e.target.dataset?.pjChave;
          if (!k) return;
          const modoDig = el("pj-polos-digitar")?.value || "valor";
          if (modoDig === "valor") edicoes.set(k, e.target.value === "" ? "" : Number(e.target.value));
          else {
            // % ao mês ou quantidade ao mês: refaz a linha inteira a partir da base, mês a mês.
            const tr = e.target.closest("tr"), b = base(serie(tr.dataset.pjLinha));
            let antes = b?.valor ?? null;
            tr.querySelectorAll("input[data-pj-chave]").forEach(inp => {
              const n = inp.value === "" ? null : Number(inp.value);
              const v = n == null || antes == null || !Number.isFinite(n) ? null : arred(modoDig === "pct" ? antes * (1 + n / 100) : antes + n);
              edicoes.set(inp.dataset.pjChave, v == null ? "" : Math.max(0, v));
              if (v == null) digitadoGrade.delete(inp.dataset.pjChave); else digitadoGrade.set(inp.dataset.pjChave, { modo: modoDig, n, v: Math.max(0, v) });
              const res = inp.parentElement.querySelector("[data-pj-res]");
              if (res) res.textContent = v == null ? "" : "= " + fmt(Math.max(0, v));
              if (v != null) antes = Math.max(0, v);
            });
          }
          renderizarTotalGrade();
          renderizarPrincipal();
        });
        el("pj-ciclo").addEventListener("change", renderizar);
        document.querySelectorAll("[data-pj-indicador]").forEach(btn => btn.addEventListener("click", () => {
          indicador = btn.dataset.pjIndicador;
          document.querySelectorAll("[data-pj-indicador]").forEach(x => x.classList.toggle("ativo", x === btn));
          const unsInd = preencherUnidades();
          mensagem(unsInd.length ? "" : "Nenhuma unidade liberada para você neste indicador.", unsInd.length ? "info" : "error");
          renderizar();
          el("pj-preencher-modo").dispatchEvent(new Event("change")); // ajusta o valor sugerido (jovens x R$)
        }));
        el("pj-corpo").addEventListener("input", e => {
          const k = e.target.dataset?.pjChave;
          if (!k) return;
          edicoes.set(k, e.target.value === "" ? "" : Number(e.target.value));
          // Atualiza os % da coluna sem redesenhar a tabela (não perde o cursor).
          const [, un, , origem] = k.split("|"), meses = mesesCiclo(), mapa = serie(un), b = base(mapa);
          el("pj-corpo").querySelectorAll(`input[data-pj-chave$="|${origem}"]`).forEach(inp => {
            const i = Number(inp.dataset.pjI), v = inp.value === "" ? null : Number(inp.value);
            const antes = i === 0 ? b?.valor : valorMeta(meses[i - 1], un, indicador, origem);
            const g = cresc(v, antes), sm = inp.parentElement.querySelector("small");
            if (sm) { sm.textContent = v == null ? "" : pct(g); sm.className = `pj-cresc ${g > 0 ? "pj-sobe" : g < 0 ? "pj-cai" : ""}`; }
          });
          renderizarRodape(un);
          renderizarAnalise(un);
          renderizarGrafico(un, mapa, metaOficial(un), meses, projetar(mapa));
          renderizarGeral();
        });
        document.querySelectorAll(".pj-obs textarea").forEach(t => t.addEventListener("input", () => edicoesObs.set(t.dataset.pjChave, t.value)));
        el("pj-salvar").addEventListener("click", salvar);
        el("pj-preencher-modo").addEventListener("change", () => {
          const modo = el("pj-preencher-modo").value, d = info();
          const b = base(serie(unidade()));
          el("pj-preencher-valor").value = modo === "pct" ? 2 : modo === "qtd" ? (d.dinheiro ? 1000 : 5) : modo === "final" ? (b ? arred(b.valor * 1.05) : "") : "";
          atualizarPreencher();
        });
        el("pj-preencher-valor").addEventListener("input", atualizarPreencher);
        el("pj-preencher-aplicar").addEventListener("click", aplicarPreencher);
        document.addEventListener("change", e => {
          const c = e.target.closest?.("[data-pj-mes]");
          if (!c) return;
          mesesEscolhidos[c.dataset.pjQual][Number(c.dataset.pjMes)] = c.checked;
          if (c.dataset.pjQual === "principal") atualizarPreencher();
        });
        el("pj-exportar").addEventListener("click", exportar);
        el("pj-cobranca-origem")?.addEventListener("change", renderizarCobranca);
        el("pj-cobranca-copiar")?.addEventListener("click", () => {
          const art = el("pj-cobranca"), faltam = (art._lista || []).filter(r => r.situacao !== "ok");
          if (faltam.length) copiarTexto(mensagemCobranca(faltam, art._origem));
        });
        el("pj-cobranca-lista")?.addEventListener("click", e => {
          const art = el("pj-cobranca"), c = e.target.closest("[data-pj-cob-copiar]"), ab = e.target.closest("[data-pj-cob-abrir]");
          if (c) { const r = (art._lista || []).find(x => x.u === c.dataset.pjCobCopiar); if (r) copiarTexto(mensagemCobranca([r], art._origem)); return; }
          if (ab) {
            const u = ab.dataset.pjCobAbrir;
            el("pj-unidade").value = u;
            if (el("pj-unidade").value !== u) { el("pj-estado").value = ""; preencherUnidades(); el("pj-unidade").value = u; }
            renderizar();
            el("pj-grafico")?.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        });
        el("pj-geral-corpo").addEventListener("click", e => {
          const tr = e.target.closest("tr[data-pj-unidade]");
          if (!tr) return;
          el("pj-unidade").value = tr.dataset.pjUnidade;
          if (el("pj-unidade").value !== tr.dataset.pjUnidade) { el("pj-estado").value = ""; preencherUnidades(); el("pj-unidade").value = tr.dataset.pjUnidade; }
          renderizar();
          el("pj-grafico")?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
        window.addEventListener("beforeunload", e => { if (edicoes.size || edicoesObs.size) { e.preventDefault(); e.returnValue = ""; } });
        await carregar();
      }

      window.configurarProjecao = () => configurar().catch(e => console.error("Projeção:", e));
    })();

    // ==================================================
    // MELHORIAS GERAIS
    // 1) leitura mais rápida  2) tabelas no celular  3) busca geral
    // 4) "dados atualizados em"  6) sair por inatividade  7) trocar/recuperar senha
    // ==================================================

    // 1) Lê uma tabela grande buscando algumas páginas ao mesmo tempo (em vez de uma por vez).
    // Não pede contagem ao banco (a contagem exata em tabela grande pode estourar o tempo).
    async function lerEmParalelo(montar, { tamanho = 1000, simultaneas = 3 } = {}) {
      const primeira = await montar({}).range(0, tamanho - 1);
      if (primeira.error) throw primeira.error;
      const todos = [...(primeira.data || [])];
      if ((primeira.data || []).length < tamanho) return todos;
      for (let inicio = tamanho; ; inicio += tamanho * simultaneas) {
        const lote = Array.from({ length: simultaneas }, (_, i) => inicio + i * tamanho);
        const respostas = await Promise.all(lote.map(ini => montar({}).range(ini, ini + tamanho - 1)));
        let acabou = false;
        for (const r of respostas) {
          if (r.error) throw r.error;
          todos.push(...(r.data || []));
          if (!r.data || r.data.length < tamanho) { acabou = true; break; }
        }
        if (acabou) return todos;
      }
    }
    window.lerEmParalelo = lerEmParalelo;

    // 2) Tabelas no celular: cada linha vira um cartão com o nome da coluna ao lado do valor.
    (() => {
      const rotular = tabela => {
        const titulos = [...tabela.querySelectorAll("thead th")].map(th => th.textContent.replace(/\?/g, "").replace(/\s+/g, " ").trim());
        if (!titulos.length) return;
        tabela.querySelectorAll("tbody tr, tfoot tr").forEach(tr => {
          [...tr.children].forEach((td, i) => { if (titulos[i] && td.dataset.label !== titulos[i]) td.dataset.label = titulos[i]; });
        });
      };
      let pendente = false;
      const tudo = () => { pendente = false; document.querySelectorAll(".main-content table").forEach(rotular); };
      new MutationObserver(() => { if (!pendente) { pendente = true; requestAnimationFrame(tudo); } })
        .observe(document.body, { childList: true, subtree: true });
    })();

    // 3) Busca geral no topo: procura nos dados que o usuário já tem acesso.
    (() => {
      const campo = $("busca-geral-campo"), caixa = $("busca-geral-resultados");
      if (!campo || !caixa) return;
      const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      const so = v => String(v ?? "").replace(/\D/g, "");
      const contem = (termo, digitos, ...valores) => valores.some(v => normalize(v).includes(termo) || (digitos.length >= 4 && so(v).includes(digitos)));
      const visivel = id => { const s = $(id); return s && !s.hidden; };
      let temporizador = null;

      function buscar(texto) {
        const termo = normalize(texto), digitos = texto.replace(/\D/g, "").length === texto.replace(/[\s.\-/]/g, "").length ? so(texto) : "";
        if (termo.length < 3) { caixa.hidden = true; return; }
        const grupos = [];
        // Carteira: só o mês mais recente de cada contrato
        if (visivel("carteira-consultores-section") && typeof window.dadosCarteira === "function") {
          const dados = window.dadosCarteira();
          const ultimo = new Map();
          dados.filter(r => contem(termo, digitos, r.empresa, r.cnpj, r.aprendiz, r.consultor)).forEach(r => {
            const k = `${so(r.cnpj)}|${normalize(r.aprendiz)}`;
            if (!ultimo.has(k) || String(r.periodo_referencia) > String(ultimo.get(k).periodo_referencia)) ultimo.set(k, r);
          });
          const itens = [...ultimo.values()].slice(0, 8);
          if (itens.length) grupos.push({ titulo: "Carteira dos Consultores", alvo: "#carteira-consultores-section", filtro: ["cc-filtro-empresa", texto], total: ultimo.size,
            itens: itens.map(r => [r.empresa || "—", [r.aprendiz, r.consultor, r.subsede, String(r.periodo_referencia || "").slice(0, 7)].filter(Boolean).join(" · ")]) });
        }
        if (visivel("substituicoes-section") && Array.isArray(subRegistros)) {
          const achados = subRegistros.filter(r => contem(termo, digitos, r.jovem, r.empresa, r.angariador, r.jovem_substituto));
          if (achados.length) grupos.push({ titulo: "Substituições", alvo: "#substituicoes-section", total: achados.length,
            itens: achados.slice(0, 8).map(r => [r.jovem || "—", [r.empresa, r.subsede, r._realizada ? "Realizada" : r._atrasada ? "Em atraso" : "Pendente"].filter(Boolean).join(" · ")]) });
        }
        if (visivel("vagas-aprendiz-section") && typeof window.dadosVagas === "function") {
          const achados = window.dadosVagas().filter(r => contem(termo, digitos, r.empresa, r.cnpj, r.curso_bi || r.curso, r.angariador, r.solicitado_por));
          if (achados.length) grupos.push({ titulo: "Vagas Aprendiz", alvo: "#vagas-aprendiz-section", filtro: ["vagas-busca", texto], total: achados.length,
            itens: achados.slice(0, 8).map(r => [r.empresa || "—", [r.curso_bi || r.curso, r.subsede, r.status_simplificado || r.status].filter(Boolean).join(" · ")]) });
        }
        caixa.innerHTML = grupos.length ? grupos.map((g, i) => `<div class="busca-grupo">
            <div class="busca-grupo-topo"><strong>${esc(g.titulo)}</strong><button type="button" data-busca-grupo="${i}">${g.total > g.itens.length ? `Ver os ${g.total}` : "Abrir"} →</button></div>
            ${g.itens.map(([a, b]) => `<button type="button" class="busca-item" data-busca-grupo="${i}"><span>${esc(a)}</span><small>${esc(b)}</small></button>`).join("")}
          </div>`).join("") : '<p class="busca-vazio">Nada encontrado nas áreas que você acessa.</p>';
        caixa.hidden = false;
        caixa._grupos = grupos;
      }

      campo.addEventListener("input", () => { clearTimeout(temporizador); temporizador = setTimeout(() => buscar(campo.value.trim()), 250); });
      campo.addEventListener("focus", () => { if (campo.value.trim().length >= 3) buscar(campo.value.trim()); });
      campo.addEventListener("keydown", e => { if (e.key === "Escape") { caixa.hidden = true; campo.blur(); } });
      document.addEventListener("click", e => { if (!e.target.closest("#busca-geral")) caixa.hidden = true; });
      caixa.addEventListener("click", e => {
        const b = e.target.closest("[data-busca-grupo]");
        if (!b) return;
        const g = caixa._grupos?.[Number(b.dataset.buscaGrupo)];
        if (!g) return;
        caixa.hidden = true;
        if (g.filtro) {
          const f = $(g.filtro[0]);
          if (f) { f.value = g.filtro[1]; f.dispatchEvent(new Event("input", { bubbles: true })); f.dispatchEvent(new Event("change", { bubbles: true })); }
        }
        document.querySelector(g.alvo)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    })();

    // 4) "Dados atualizados em" em cada área.
    async function mostrarUltimaAtualizacao() {
      if (!sb || !currentUser) return;
      const { data, error } = await sb.rpc("portal_ultima_atualizacao");
      const datas = !error && data ? data : {};
      document.querySelectorAll("[data-atualizado]").forEach(p => {
        const chave = p.dataset.atualizado, quando = datas[chave];
        const partes = [];
        if (quando) partes.push(`Dados atualizados em ${new Date(quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}`);
        if (chave === "carteira" && typeof window.dadosCarteira === "function") {
          const meses = window.dadosCarteira().map(r => String(r.periodo_referencia || "").slice(0, 7)).filter(Boolean).sort();
          if (meses.length) { const [a, m] = meses.at(-1).split("-"); partes.push(`dados até ${new Date(Number(a), Number(m) - 1, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}`); }
        }
        p.textContent = partes.join(" · ");
        p.hidden = !partes.length;
        if (quando) {
          const dias = (Date.now() - new Date(quando).getTime()) / 864e5;
          p.classList.toggle("atualizado-antigo", dias > 7);
          if (dias > 7) p.textContent += " — atenção: faz mais de 7 dias";
        }
      });
    }
    window.mostrarUltimaAtualizacao = mostrarUltimaAtualizacao;

    // 6) Sai sozinho depois de 30 minutos sem uso (avisa 2 minutos antes).
    (() => {
      const LIMITE = 30 * 60 * 1000, AVISO = 2 * 60 * 1000;
      let ultimoUso = Date.now(), contagem = null;
      const aviso = $("inatividade-aviso");
      const usou = () => {
        ultimoUso = Date.now();
        if (aviso && !aviso.hidden) { aviso.hidden = true; clearInterval(contagem); contagem = null; }
      };
      ["mousemove", "keydown", "click", "scroll", "touchstart"].forEach(ev => document.addEventListener(ev, usou, { passive: true, capture: true }));
      $("inatividade-continuar")?.addEventListener("click", usou);
      setInterval(async () => {
        if (!currentUser || $("portal-section")?.hidden) { ultimoUso = Date.now(); return; }
        const parado = Date.now() - ultimoUso;
        if (parado >= LIMITE) {
          try { await sb.auth.signOut({ scope: "local" }); } catch (_) { /* a página recarrega de qualquer jeito */ }
          try { sessionStorage.setItem("portal-saiu-inatividade", "1"); } catch (_) { /* sem armazenamento */ }
          window.location.reload();
        } else if (parado >= LIMITE - AVISO && aviso && aviso.hidden) {
          aviso.hidden = false;
          clearInterval(contagem);
          contagem = setInterval(() => {
            const restante = Math.max(0, Math.ceil((LIMITE - (Date.now() - ultimoUso)) / 1000));
            if ($("inatividade-segundos")) $("inatividade-segundos").textContent = restante;
          }, 1000);
        }
      }, 15000);
      try {
        if (sessionStorage.getItem("portal-saiu-inatividade")) {
          sessionStorage.removeItem("portal-saiu-inatividade");
          showMessage("login-message", "Você saiu automaticamente depois de 30 minutos sem usar o portal. Entre de novo.", "success");
        }
      } catch (_) { /* sem armazenamento */ }
    })();

    // 7) Trocar a senha e "Esqueci minha senha".
    (() => {
      const modal = $("senha-modal");
      if (!modal) return;
      const abrir = (titulo, texto) => {
        $("senha-titulo").textContent = titulo;
        $("senha-texto").textContent = texto;
        $("senha-nova").value = ""; $("senha-confirma").value = "";
        clearMessage("senha-mensagem");
        modal.hidden = false;
        setTimeout(() => $("senha-nova").focus(), 50);
      };
      window.abrirTrocaSenha = abrir;
      $("trocar-senha-btn")?.addEventListener("click", () => abrir("Trocar senha", "Escolha uma nova senha com pelo menos 8 caracteres."));
      $("senha-cancelar")?.addEventListener("click", () => { modal.hidden = true; });
      $("senha-form")?.addEventListener("submit", async e => {
        e.preventDefault();
        const nova = $("senha-nova").value, confirma = $("senha-confirma").value;
        if (nova.length < 8) { showMessage("senha-mensagem", "A senha precisa ter pelo menos 8 caracteres."); return; }
        if (nova !== confirma) { showMessage("senha-mensagem", "As duas senhas estão diferentes."); return; }
        const botao = $("senha-salvar");
        setLoading(botao, true, "Salvando…");
        try {
          const { error } = await sb.auth.updateUser({ password: nova });
          if (error) throw error;
          showMessage("senha-mensagem", "Senha alterada! Use a nova senha no próximo acesso.", "success");
          setTimeout(() => { modal.hidden = true; }, 1500);
        } catch (error) {
          showMessage("senha-mensagem", /same|different from the old/i.test(error?.message || "") ? "A nova senha precisa ser diferente da atual." : friendlyError(error));
        } finally {
          setLoading(botao, false);
        }
      });
      $("esqueci-senha")?.addEventListener("click", async () => {
        const email = $("email")?.value.trim();
        if (!email) { showMessage("login-message", "Digite seu e-mail no campo acima e clique de novo em \"Esqueci minha senha\"."); $("email")?.focus(); return; }
        const botao = $("esqueci-senha");
        setLoading(botao, true, "Enviando…");
        try {
          const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + window.location.pathname });
          if (error) throw error;
          showMessage("login-message", `Se ${email} tiver acesso ao portal, chega um e-mail com o link para criar uma nova senha. Confira também o spam.`, "success");
        } catch (error) {
          showMessage("login-message", friendlyError(error));
        } finally {
          setLoading(botao, false);
        }
      });
      // Quando a pessoa volta pelo link do e-mail, o Supabase avisa "PASSWORD_RECOVERY".
      sb?.auth?.onAuthStateChange?.(event => {
        if (event === "PASSWORD_RECOVERY") setTimeout(() => abrir("Criar nova senha", "Você entrou pelo link de recuperação. Escolha sua nova senha (pelo menos 8 caracteres)."), 300);
      });
    })();

    // ==================================================
    // CARTEIRA: REUNIÕES E LIGAÇÕES DOS CONSULTORES (admin e supervisor)
    // ==================================================
    (() => {
      const el = id => document.getElementById(id);
      let linhas = [];
      const iso = d => d.toISOString().slice(0, 10);
      const segunda = (d = new Date()) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return iso(x); };
      async function carregar() {
        const painel = el("cc-atividades");
        if (!painel || !currentUser || !["admin", "supervisor"].includes(currentProfile?.role)) return;
        const desde = new Date(); desde.setDate(desde.getDate() - 35);
        const [a, r] = await Promise.all([
          sb.from("consultor_atividades").select("*").gte("semana", segunda(desde)).order("semana", { ascending: false }),
          sb.from("consultor_reunioes").select("user_id,consultor,subsede,data,andamento,atualizado_em").gte("data", iso(desde)).order("data", { ascending: false })
        ]);
        if (a.error && r.error) { painel.hidden = true; return; }   // tabelas ainda não criadas
        const esta = segunda(), semanas4 = [0, 1, 2, 3].map(i => { const d = new Date(); d.setDate(d.getDate() - 7 * i); return segunda(d); });
        const hoje = iso(new Date()), ha30 = iso(new Date(Date.now() - 30 * 864e5));
        const por = new Map();
        const pegar = x => {
          if (!por.has(x.user_id)) por.set(x.user_id, { consultor: x.consultor || "—", subsede: subsedePadrao(x.subsede) || "—", ativ: [], reu: [] });
          return por.get(x.user_id);
        };
        (a.data || []).forEach(x => pegar(x).ativ.push(x));
        (r.data || []).forEach(x => pegar(x).reu.push(x));
        const semanaDe = data => segunda(new Date(data + "T12:00:00"));
        linhas = [...por.values()].map(x => {
          const valida = x.reu.filter(m => m.andamento !== "Cancelada");
          const reuEsta = valida.filter(m => semanaDe(m.data) === esta).length;
          const reu4 = valida.filter(m => semanas4.includes(semanaDe(m.data))).length / 4;
          const atual = x.ativ.find(w => w.semana === esta);
          const lig4 = x.ativ.filter(w => semanas4.includes(w.semana)).reduce((t, w) => t + (Number(w.ligacoes) || 0), 0) / 4;
          const ult30 = x.reu.filter(m => m.data >= ha30 && m.data <= hoje);
          return { ...x, reuEsta, reu4, ligEsta: atual?.ligacoes ?? null, lig4,
            andamento: x.reu.filter(m => ["Realizada", "Proposta enviada", "Em negociação"].includes(m.andamento)).length,
            fechadas: ult30.filter(m => m.andamento === "Fechada (contratou)").length,
            ultima: [...x.ativ.map(w => w.atualizado_em), ...x.reu.map(m => m.atualizado_em)].filter(Boolean).sort().at(-1) };
        }).sort((p, q) => q.reu4 - p.reu4 || p.consultor.localeCompare(q.consultor, "pt-BR"));
        painel.hidden = !linhas.length;
        const n = v => v == null ? '<span class="cc-sem-anotacao">não anotou</span>' : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
        el("cc-atividades-corpo").innerHTML = linhas.map(x => `<tr><td><strong>${escaparHTML(x.consultor)}</strong></td><td>${escaparHTML(x.subsede)}</td>
          <td>${n(x.reuEsta)}</td><td>${n(x.ligEsta)}</td><td>${n(x.reu4)}</td><td>${n(x.lig4)}</td><td>${n(x.andamento)}</td><td>${n(x.fechadas)}</td>
          <td>${x.ultima ? new Date(x.ultima).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—"}</td></tr>`).join("");
      }
      document.addEventListener("click", e => {
        if (e.target.id !== "cc-atividades-exportar") return;
        baixarExcel(`reunioes-e-ligacoes-${dataArquivo()}.xlsx`, [{ nome: "Reuniões e ligações", titulo: "Reuniões e ligações dos consultores — semana atual, média de 4 semanas e andamento",
          colunas: [{ titulo: "Consultor" }, { titulo: "Subsede" }, { titulo: "Reuniões (esta semana)", tipo: "inteiro" }, { titulo: "Ligações (esta semana)", tipo: "inteiro" },
            { titulo: "Média de reuniões (4 sem.)", tipo: "numero" }, { titulo: "Média de ligações (4 sem.)", tipo: "numero" },
            { titulo: "Reuniões em andamento", tipo: "inteiro" }, { titulo: "Fechadas (30 dias)", tipo: "inteiro" }],
          linhas: linhas.map(x => [x.consultor, x.subsede, x.reuEsta, x.ligEsta, x.reu4, x.lig4, x.andamento, x.fechadas]) }]);
      });
      window.carregarAtividadesConsultores = () => carregar().catch(() => {});
    })();

// =====================================================================
// CARTEIRA — EVOLUÇÃO MENSAL DOS CONSULTORES (tabela bi_carteira_resumo,
// aba "Carteira Subsede" da planilha Resultados_Subsede; carteira-resumo.sql)
// =====================================================================
(() => {
  const $r = id => document.getElementById(id);
  let linhas = null, carregando = false, atualizado = null;
  const norm = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const moeda = v => v == null ? "—" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(v);
  const inteiro = v => v == null ? "—" : Math.round(v).toLocaleString("pt-BR");
  const pct = v => v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
  const mesTxt = m => new Date(m + "T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(". de ", "/").replace(" de ", "/").replace(".", "");
  const ind = () => $r("cc-resumo-indicador")?.value || "jovens";
  const fmt = v => ind() === "jovens" ? inteiro(v) : moeda(v);

  async function carregar() {
    if (carregando || linhas) return;
    if (typeof currentUser === "undefined" || !currentUser) return;
    carregando = true;
    const sbc = window.sb || (typeof sb !== "undefined" ? sb : null);
    if (!sbc) { carregando = false; return; }
    const { data, error } = await sbc.from("bi_carteira_resumo").select("subsede,consultor,mes,faturamento,jovens,tkm,data_inicio").order("mes");
    carregando = false;
    const painel = $r("cc-resumo");
    if (error) {
      if (/does not exist|schema cache|Could not find/i.test(error.message || "")) { if (painel) painel.hidden = true; return; }
      $r("cc-resumo-referencia").textContent = "Não foi possível ler o resumo: " + (error.message || error);
      return;
    }
    linhas = (data || []).map(r => ({ ...r, subsede: String(r.subsede || "").trim(), mes: String(r.mes).slice(0, 7) + "-01" }));
    if (painel) painel.hidden = !linhas.length;
    if (!linhas.length) { linhas = null; return; }
    atualizado = await sbc.rpc("carteira_resumo_atualizacao").then(r => r.data, () => null);
    const subs = [...new Set(linhas.map(r => r.subsede))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    preencherConsultores();
    const sel = $r("cc-resumo-subsede");
    sel.replaceChildren(new Option(subs.length > 1 ? "Todas (global)" : "Todas", ""), ...subs.map(s => new Option(s, s)));
    renderizar();
  }

  function preencherConsultores() {
    const sel = $r("cc-resumo-consultor");
    if (!sel || !linhas) return;
    const sub = $r("cc-resumo-subsede").value, atual = sel.value;
    const nomes = [...new Set(linhas.filter(r => !sub || r.subsede === sub).map(r => r.consultor))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    sel.replaceChildren(new Option("Os 5 primeiros da lista", ""), ...nomes.map(n => new Option(n, norm(n))));
    sel.value = nomes.some(n => norm(n) === atual) ? atual : "";
  }

  function calcular() {
    const sub = $r("cc-resumo-subsede").value, i = ind();
    const base = linhas.filter(r => !sub || r.subsede === sub);
    const meses = [...new Set(base.map(r => r.mes))].sort();
    // Um consultor = mesmo nome na mesma subsede (no global, soma as subsedes do mesmo nome).
    const chave = r => sub ? norm(r.consultor) + "|" + norm(r.subsede) : norm(r.consultor);
    const grupos = new Map(), total = new Map();
    base.forEach(r => {
      const k = chave(r);
      if (!grupos.has(k)) grupos.set(k, { consultor: r.consultor, subsedes: new Set(), inicio: null, meses: new Map() });
      const g = grupos.get(k);
      g.subsedes.add(r.subsede);
      if (r.data_inicio && (!g.inicio || r.data_inicio < g.inicio)) g.inicio = r.data_inicio;
      [g.meses, total].forEach(mp => { const x = mp.get(r.mes) || { f: 0, j: 0 }; x.f += Number(r.faturamento) || 0; x.j += Number(r.jovens) || 0; mp.set(r.mes, x); });
    });
    const valor = x => !x ? null : i === "jovens" ? x.j : i === "faturamento" ? x.f : (x.j > 0 ? x.f / x.j : null);
    const ult = meses.at(-1), ant = meses.at(-2);
    const linhaDe = (nome, mp, extra = {}) => {
      const vals = meses.map(m => valor(mp.get(m)));
      // Crescimento no ano só para quem já tinha resultado no 1º mês da tabela (quem começou depois é "novo").
      const prim = vals[0], u = vals.at(-1), a = vals.at(-2), iNovo = vals.findIndex(v => v > 0);
      const tot = meses.map(m => valor(total.get(m)));
      const parts = i === "tkm" ? meses.map(() => null) : vals.map((v, n) => v != null && tot[n] > 0 ? v / tot[n] : null);
      return { nome, vals, parts, ultimo: u, novo: !(prim > 0) && iNovo > 0 ? meses[iNovo] : null, cAno: prim > 0 && u != null ? u / prim - 1 : null, cMes: a > 0 && u != null ? u / a - 1 : null,
        part: i !== "tkm" && u != null && valor(total.get(ult)) > 0 ? u / valor(total.get(ult)) : null, ...extra };
    };
    const itens = [...grupos.values()].map(g => linhaDe(g.consultor, g.meses, { subsedes: [...g.subsedes].join(", "), inicio: g.inicio, temUltimo: g.meses.has(ult) }));
    const ordem = $r("cc-resumo-ordem").value, chaveOrd = x => ordem === "ano" ? x.cAno : ordem === "mes" ? x.cMes : x.ultimo;
    itens.sort((a, b) => (chaveOrd(b) ?? -Infinity) - (chaveOrd(a) ?? -Infinity) || a.nome.localeCompare(b.nome, "pt-BR"));
    return { sub, meses, itens, totalLinha: linhaDe(sub ? `Total ${sub}` : "Total — todas as subsedes", total), ult, ant };
  }

  function renderizar() {
    if (!linhas?.length) return;
    const { sub, meses, itens, totalLinha, ult } = calcular(), i = ind();
    const nomeInd = { jovens: "jovens ativos", faturamento: "faturamento", tkm: "ticket médio" }[i];
    $r("cc-resumo-referencia").textContent = `${nomeInd[0].toUpperCase() + nomeInd.slice(1)} de cada consultor, de ${mesTxt(meses[0])} a ${mesTxt(ult)} · ${sub ? sub : "todas as subsedes (global)"}` +
      (atualizado ? ` · planilha atualizada em ${new Date(atualizado).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : "");
    const cls = v => v > 0 ? "cc-var-sobe" : v < 0 ? "cc-var-cai" : "";
    $r("cc-resumo-cabeca").innerHTML = `<tr><th>Consultor</th>${meses.map(m => `<th>${mesTxt(m)}</th>`).join("")}<th>Cresc. no ano</th><th>Último mês</th>${i !== "tkm" ? "<th>% do total</th>" : ""}</tr>`;
    const linhaHtml = (x, total) => `<tr class="${total ? "cc-resumo-total" : x.temUltimo === false ? "cc-resumo-saiu" : ""}">
      <td>${total ? `<strong>${esc(x.nome)}</strong>` : `<strong>${esc(x.nome)}</strong><small>${esc(x.subsedes)}${x.inicio ? ` · desde ${new Date(x.inicio + "T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "numeric" })}` : ""}</small>`}</td>
      ${x.vals.map((v, n) => `<td>${fmt(v)}${!total && x.parts[n] != null ? `<small class="cc-resumo-part">${(x.parts[n] * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</small>` : ""}</td>`).join("")}
      <td class="${cls(x.cAno)}">${x.novo ? `<small class="cc-resumo-novo">novo · ${mesTxt(x.novo)}</small>` : pct(x.cAno)}</td><td class="${cls(x.cMes)}">${pct(x.cMes)}</td>
      ${i !== "tkm" ? `<td>${total ? "100%" : x.part == null ? "—" : (x.part * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%"}</td>` : ""}</tr>`;
    $r("cc-resumo-corpo").innerHTML = linhaHtml(totalLinha, true) + itens.map(x => linhaHtml(x)).join("");
    // Gráfico: total e os 5 primeiros da ordem escolhida.
    if (window.Chart && $r("cc-resumo-canvas")) {
      const cores = ["#245b91", "#16835b", "#d97706", "#7c3aed", "#c2413b"];
      const escolhido = $r("cc-resumo-consultor")?.value || "";
      const top = escolhido ? itens.filter(x => norm(x.nome) === escolhido) : itens.slice(0, 5);
      // Com um consultor escolhido (ou só um na lista), mostra o número e o % do total em cada ponto.
      const comRotulo = top.length === 1;
      const pctTxt = v => v == null ? "" : `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% do total`;
      const ultimoIdx = d => { for (let k = d.length - 1; k >= 0; k--) if (d[k] != null) return k; return -1; };
      // Faixas separadas: a linha do consultor fica em cima e a do total embaixo, sem se cruzar.
      const faixa = (vals, cima) => {
        const v = vals.filter(x => x != null); if (!v.length) return {};
        const mn = Math.min(...v), mx = Math.max(...v), sp = Math.max(mx - mn, Math.abs(mx) * 0.03, 1);
        return cima ? { min: mn - sp * 1.25, max: mx + sp * 0.45 } : { min: mn - sp * 0.3, max: mx + sp * 1.7 };
      };
      const gradiente = cor => ctx => {
        const { chart } = ctx, a = chart.chartArea;
        if (!a) return cor + "22";
        const g = chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
        g.addColorStop(0, cor + "38"); g.addColorStop(1, cor + "00");
        return g;
      };
      const etiqueta = (cor, fundo = "#ffffff") => ({ backgroundColor: fundo, borderColor: cor + "55", borderWidth: 1, borderRadius: 7, padding: { top: 3, bottom: 3, left: 6, right: 6 } });
      const semEixo = { display: false, grid: { display: false } };
      const eixoX = { grid: { display: false }, border: { display: false }, ticks: { color: "#6b7a8f", font: { size: 11.5, weight: "600" } } };
      const escSel = $r("cc-resumo-escala");
      if (escSel) {
        escSel.closest("label").hidden = comRotulo;
        const rot = $r("cc-resumo-rotulos")?.closest("label"); if (rot) rot.hidden = comRotulo;
        const opPart = escSel.querySelector('option[value="part"]'); if (opPart) opPart.hidden = i === "tkm";
        if (i === "tkm" && escSel.value === "part") escSel.value = "cresc";
      }
      let cfg;
      if (comRotulo) {
        const ds = top.map((x, n) => ({
          label: x.nome, data: x.vals, borderColor: cores[n], borderWidth: 3,
          backgroundColor: gradiente(cores[n]), fill: "start",
          tension: .35, cubicInterpolationMode: "monotone", spanGaps: true, yAxisID: "y",
          pointRadius: 4.5, pointHoverRadius: 7, pointBackgroundColor: "#fff", pointBorderColor: cores[n], pointBorderWidth: 2.5,
          datalabels: { display: ctx => ctx.dataset.data[ctx.dataIndex] != null, align: "top", anchor: "end", offset: 6, color: cores[n], textAlign: "center",
            font: { weight: "700", size: 11 }, ...etiqueta(cores[n]),
            formatter: (v, ctx) => i === "tkm" || x.parts[ctx.dataIndex] == null ? fmt(v) : [fmt(v), pctTxt(x.parts[ctx.dataIndex])] }
        }));
        if (i !== "tkm") ds.unshift({
          label: totalLinha.nome, data: totalLinha.vals, borderColor: "#a3b1c2", borderWidth: 2, borderDash: [6, 5], backgroundColor: "#a3b1c2",
          pointRadius: 2.5, pointBackgroundColor: "#a3b1c2", tension: .35, cubicInterpolationMode: "monotone", yAxisID: "y2",
          datalabels: { display: true, align: "bottom", offset: 5, color: "#7b8797", font: { size: 9.5, weight: "600" }, formatter: v => fmt(v) }
        });
        cfg = { type: "line", data: { labels: meses.map(mesTxt), datasets: ds },
          options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
            plugins: {
              legend: { position: "bottom", labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8, padding: 18, color: "#4a5b70", font: { size: 12, weight: "600" } } },
              tooltip: { backgroundColor: "#17365d", padding: 10, cornerRadius: 8, titleFont: { weight: "700" },
                callbacks: { label: ctx => { const x = top.find(t => t.nome === ctx.dataset.label); const p = x?.parts?.[ctx.dataIndex]; return ` ${ctx.dataset.label}: ${fmt(ctx.raw)}${p != null && i !== "tkm" ? ` (${pctTxt(p)})` : ""}`; } } }
            },
            layout: { padding: { top: 34, right: 18, left: 18, bottom: 0 } },
            scales: { x: eixoX, y: { ...semEixo, ...(i === "tkm" ? { grace: "15%" } : faixa(top[0]?.vals || [], true)) },
              ...(i !== "tkm" ? { y2: { ...semEixo, position: "right", ...faixa(totalLinha.vals, false) } } : {}) } } };
      } else {
        // Vários consultores: todos na MESMA escala, para comparar de verdade.
        //  cresc = quanto cada um cresceu desde o 1º mês (todos partem do 0%); part = % do total; valor = número.
        const esc = escSel?.value || "cresc";
        const transf = vals => {
          if (esc === "valor") return vals.slice();
          if (esc === "part") return null;
          const v0 = vals.find(v => v > 0);
          return vals.map(v => v == null || !(v0 > 0) ? null : (v / v0 - 1) * 100);
        };
        const fmtEsc = v => v == null ? "" : esc === "valor" ? fmt(v) : `${esc === "cresc" && v > 0 ? "+" : ""}${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
        const rotulos = $r("cc-resumo-rotulos")?.checked !== false;
        const serieDe = x => esc === "part" ? x.parts.map(p => p == null ? null : p * 100) : transf(x.vals);
        const ds = top.map((x, n) => ({
          label: x.nome, data: serieDe(x), borderColor: cores[n], backgroundColor: cores[n], borderWidth: 2.6,
          tension: .35, cubicInterpolationMode: "monotone", spanGaps: true,
          pointRadius: ctx => ctx.dataIndex === ultimoIdx(ctx.dataset.data) ? 5 : (rotulos ? 3 : 0), pointHoverRadius: 6,
          pointBackgroundColor: "#fff", pointBorderColor: cores[n], pointBorderWidth: 2.2,
          // Rótulo de dados em cada mês (o último já aparece na etiqueta do fim da linha). "auto" esconde os que encavalam.
          datalabels: rotulos ? { display: ctx => ctx.dataIndex !== ultimoIdx(ctx.dataset.data) && ctx.dataset.data[ctx.dataIndex] != null ? "auto" : false,
            align: "top", anchor: "end", offset: 3, color: cores[n], font: { weight: "700", size: 9.5 },
            backgroundColor: "#ffffffd9", borderRadius: 4, padding: { top: 1, bottom: 1, left: 3, right: 3 },
            formatter: v => fmtEsc(v) } : { display: false }
        }));
        if (esc === "cresc" && i !== "tkm") ds.push({
          label: sub ? `Total ${sub}` : "Total GERAR", data: transf(totalLinha.vals), borderColor: "#9aa7b8", backgroundColor: "#9aa7b8",
          borderWidth: 2, borderDash: [6, 5], tension: .35, cubicInterpolationMode: "monotone", spanGaps: true,
          pointRadius: ctx => ctx.dataIndex === ultimoIdx(ctx.dataset.data) ? 4 : 0, pointBackgroundColor: "#9aa7b8", datalabels: { display: false }
        });
        // Nome + valor no fim de cada linha, afastando um do outro para não encavalar.
        const nomesFim = { id: "nomesFim", afterDatasetsDraw(chart) {
          const { ctx, chartArea: a } = chart;
          const itensFim = chart.data.datasets.map((d, k) => {
            const j = ultimoIdx(d.data), pt = chart.getDatasetMeta(k).data[j];
            return j < 0 || !pt || chart.getDatasetMeta(k).hidden ? null : { y: pt.y, x: pt.x, cor: d.borderColor, txt: `${d.label.split(" ")[0]} ${fmtEsc(d.data[j])}`, total: !!d.borderDash };
          }).filter(Boolean).sort((p, q) => p.y - q.y);
          for (let k = 1; k < itensFim.length; k++) if (itensFim[k].y - itensFim[k - 1].y < 19) itensFim[k].y = itensFim[k - 1].y + 19;
          const excesso = itensFim.length ? itensFim.at(-1).y - (a.bottom - 6) : 0;
          if (excesso > 0) itensFim.forEach(t => { t.y -= excesso; });
          ctx.save(); ctx.textBaseline = "middle";
          itensFim.forEach(t => {
            ctx.font = `${t.total ? "600" : "800"} 11px Manrope, Arial, sans-serif`;
            const w = ctx.measureText(t.txt).width + 12, x0 = t.x + 10;
            ctx.fillStyle = "#ffffff"; ctx.strokeStyle = t.cor + "77"; ctx.lineWidth = 1;
            ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x0, t.y - 10, w, 20, 7); else ctx.rect(x0, t.y - 10, w, 20); ctx.fill(); ctx.stroke();
            ctx.fillStyle = t.total ? "#6b7a8f" : t.cor; ctx.fillText(t.txt, x0 + 6, t.y + .5);
          });
          ctx.restore();
        } };
        // Linha do 0% (ponto de partida) no modo crescimento.
        const linhaZero = { id: "linhaZero", beforeDatasetsDraw(chart) {
          if (esc !== "cresc") return;
          const { ctx, chartArea: a, scales: { y } } = chart, y0 = y.getPixelForValue(0);
          if (y0 < a.top || y0 > a.bottom) return;
          ctx.save(); ctx.strokeStyle = "#cfd8e3"; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(a.left, y0); ctx.lineTo(a.right, y0); ctx.stroke();
          ctx.setLineDash([]); ctx.fillStyle = "#8a97a8"; ctx.font = "600 10px Manrope, Arial, sans-serif"; ctx.fillText(`${mesTxt(meses[0])} = 0%`, a.left + 4, y0 + 13); ctx.restore();
        } };
        cfg = { type: "line", data: { labels: meses.map(mesTxt), datasets: ds }, plugins: [nomesFim, linhaZero],
          options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
            plugins: {
              // Legenda embaixo: clique num nome para esconder/mostrar a linha dele.
              legend: { position: "bottom", labels: { usePointStyle: true, padding: 18, color: "#34445a", font: { size: 12, weight: "600" },
                generateLabels: chart => chart.data.datasets.map((d, k) => ({
                  text: d.borderDash ? `${d.label} (referência)` : `${d.label}${top[k]?.subsedes ? ` · ${top[k].subsedes}` : ""}`,
                  fillStyle: d.borderDash ? "#ffffff" : d.borderColor, strokeStyle: d.borderColor, lineWidth: 2, lineDash: d.borderDash || [],
                  pointStyle: d.borderDash ? "line" : "circle", hidden: !chart.isDatasetVisible(k), datasetIndex: k, fontColor: chart.isDatasetVisible(k) ? "#34445a" : "#a3afbd" })) } },
              tooltip: { backgroundColor: "#17365d", padding: 10, cornerRadius: 8, titleFont: { weight: "700" }, itemSort: (p, q) => q.raw - p.raw,
                callbacks: { label: ctx => {
                  const x = top.find(t => t.nome === ctx.dataset.label), real = x ? x.vals[ctx.dataIndex] : totalLinha.vals[ctx.dataIndex];
                  return ` ${ctx.dataset.label}: ${fmtEsc(ctx.raw)}${esc !== "valor" && real != null ? ` (${fmt(real)})` : ""}`; } } }
            },
            layout: { padding: { top: 22, right: 150, left: 12, bottom: 0 } },
            scales: { x: eixoX, y: { ...semEixo, grace: "12%" } } } };
      }
      window.__ccResumoGrafico?.destroy?.();
      window.__ccResumoGrafico = new Chart($r("cc-resumo-canvas"), cfg);
    }
  }

  function exportar() {
    if (!linhas?.length) return;
    const { sub, meses, itens, totalLinha } = calcular(), i = ind(), tipo = i === "jovens" ? "inteiro" : "moeda";
    const nomeInd = { jovens: "Jovens ativos", faturamento: "Faturamento", tkm: "Ticket médio" }[i];
    window.baixarExcel(`evolucao-consultores-${i}${sub ? "-" + norm(sub).replace(/[^a-z0-9]+/g, "-") : ""}.xlsx`, [{
      nome: nomeInd, titulo: `${nomeInd} por consultor — ${sub || "todas as subsedes (global)"}`,
      colunas: [{ titulo: "Consultor", largura: 24 }, { titulo: "Subsede", largura: 22 }, ...meses.map(m => ({ titulo: mesTxt(m), tipo })), { titulo: "Crescimento no ano", tipo: "pct" }, { titulo: "Crescimento no último mês", tipo: "pct" }],
      linhas: [totalLinha, ...itens].map(x => [x.nome, x.subsedes || "", ...x.vals, x.cAno, x.cMes])
    }]);
  }

  function ligar() {
    if (window.__ccResumoLigado || !$r("cc-resumo")) return;
    window.__ccResumoLigado = true;
    ["cc-resumo-indicador", "cc-resumo-ordem", "cc-resumo-consultor", "cc-resumo-escala", "cc-resumo-rotulos"].forEach(id => $r(id)?.addEventListener("change", renderizar));
    $r("cc-resumo-subsede")?.addEventListener("change", () => { preencherConsultores(); renderizar(); });
    $r("cc-resumo-exportar")?.addEventListener("click", exportar);
    const tentar = () => { if (location.hash === "#carteira-consultores-section" || !$r("carteira-consultores-section")?.hidden) carregar().catch(() => {}); };
    window.addEventListener("hashchange", tentar);
    document.addEventListener("click", e => { if (e.target.closest?.('a[href="#carteira-consultores-section"]')) setTimeout(() => carregar().catch(() => {}), 50); });
    setTimeout(tentar, 2500);
  }
  window.ccResumoRecarregar = () => { linhas = null; carregar().catch(() => {}); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ligar); else ligar();
})();


/* =====================================================================
   TERMOS DE PARCERIA — planilha Google Sheets → tabela termos_parceria
   (Apps Script "Termos de Parceria"). Só admin ou quem está em termos_acessos.
===================================================================== */
(() => {
  const $t = id => document.getElementById(id);
  const norm = v => String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const int = v => Math.round(Number(v) || 0).toLocaleString("pt-BR");
  const pctTxt = (a, b) => b > 0 ? `${(a / b * 100).toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%` : "—";
  const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const mesRot = m => m ? `${CURTO[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}` : "—";
  const dataBR = d => d ? new Date(d + "T12:00:00").toLocaleDateString("pt-BR") : "—";
  const fonte = "Manrope, 'Segoe UI', Arial, sans-serif", TINTA = "#17365d";
  const COR_ORIGEM = { "Prospecção": "#245b91", "Receptivo": "#2bb3a3", "Aditivo": "#e29a2d", "Outros": "#9b6bd6", "Não informado": "#c3cbd6" };
  const ORIGENS = Object.keys(COR_ORIGEM);
  const COR_PARCERIA = { "Nova parceria": "#1f9d6b", "Expansão": "#e29a2d", "Não informado": "#c3cbd6" };
  // categorias usadas nas barras empilhadas: origem do termo ou nova parceria × expansão
  const separacao = () => $t("tp-separar")?.value === "parceria"
    ? { cats: Object.keys(COR_PARCERIA), cor: COR_PARCERIA, de: r => r.parceriaCat, destaque: "Nova parceria", rot: "nova" }
    : { cats: ORIGENS, cor: COR_ORIGEM, de: r => r.origemCat, destaque: "Prospecção", rot: "prosp." };
  const hoje = new Date(); hoje.setHours(12, 0, 0, 0);
  const dias = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 864e5);
  const nomeBonito = s => { const t = String(s || "").trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ""; };

  let vigencias = [];
  let termos = [], prosp = [], ativ = [], cart = new Map(), carteiraMes = null, iniciado = false, carregado = false;
  const graficos = {}, filtroCart = { v: "" };

  const origemDe = o => { const n = norm(o); if (!n) return "Não informado"; if (n.startsWith("prospec")) return "Prospecção"; if (n.startsWith("recept")) return "Receptivo"; if (n.includes("aditivo")) return "Aditivo"; return "Outros"; };
  const statusDe = s => { const n = norm(s); if (!n) return "Sem status"; if (n.startsWith("assinado")) return "Assinado"; if (n.startsWith("cancel")) return "Cancelado"; return "Em análise"; };
  const tipoDe = t => { const n = norm(t).toUpperCase(); return n.includes("AG") ? "AG" : n.includes("GE") ? "GE" : ""; };
  const mesDaAba = a => { const n = norm(a), i = MESES.findIndex(m => n.startsWith(m)), ano = (n.match(/(\d{2,4})\s*$/) || [])[1]; return i < 0 ? "" : `${ano ? (ano.length === 2 ? "20" + ano : ano) : hoje.getFullYear()}-${String(i + 1).padStart(2, "0")}`; };

  async function lerTodas(tabela, campos) {
    const sbc = window.sb || (typeof sb !== "undefined" ? sb : null), out = [];
    for (let i = 0; i < 20000; i += 1000) {
      const { data, error } = await sbc.from(tabela).select(campos).range(i, i + 999);
      if (error) throw error;
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return out;
  }

  async function configurar() {
    const sec = $t("termos-section"), nav = $t("termos-nav-link");
    if (!sec || !nav || typeof currentUser === "undefined" || !currentUser) return;
    const sbc = window.sb || (typeof sb !== "undefined" ? sb : null);
    let pode = typeof currentProfile !== "undefined" && currentProfile?.role === "admin";
    if (!pode) pode = await sbc.rpc("portal_tem_termos").then(r => !!r.data, () => false);
    sec.hidden = !pode; nav.hidden = !pode;
    if (!pode) return;
    if (!iniciado) {
      iniciado = true;
      ["tp-subsede", "tp-mes", "tp-angariador", "tp-adm", "tp-projeto", "tp-origem", "tp-cresc-modo", "tp-conv-por", "tp-parceria", "tp-separar", "tp-ades-por"].forEach(id => $t(id)?.addEventListener("change", renderizar));
      $t("tp-exportar")?.addEventListener("click", exportar);
      $t("tp-pdf")?.addEventListener("click", relatorioPdf);
      $t("tp-link-busca")?.addEventListener("input", () => tabelaLinks(filtrados()));
      $t("tp-cart-filtro")?.addEventListener("click", e => { const b = e.target.closest("button[data-f]"); if (!b) return; filtroCart.v = b.dataset.f; [...$t("tp-cart-filtro").children].forEach(x => x.classList.toggle("ativo", x === b)); renderizar(); });
    }
    if (!carregado) await carregar();
  }

  async function carregar() {
    const sbc = window.sb || (typeof sb !== "undefined" ? sb : null);
    $t("tp-msg").textContent = "Carregando termos…";
    try {
      const [t, p, a] = await Promise.all([
        lerTodas("termos_parceria", "id,subsede,aba,id_empresa,nova,origem,angariador,adm,empresa,cnpj,cnpj_num,data_envio,status,data_sistema,tipo,fisico_digital,convenio_parceria,link,adesao_link,obs"),
        lerTodas("termos_assist_prospeccao", "data,assistente,consultora,subsede,empresa,cnpj,resultado,motivo"),
        lerTodas("termos_assist_atividades", "data,assistente,consultora,atividade,descricao,quantidade")
      ]);
      termos = t.filter(r => r.empresa || r.cnpj_num).map(r => {  // linha em branco no meio da aba não conta
        const status = statusDe(r.status), mes = (r.data_envio || "").slice(0, 7) || mesDaAba(r.aba);
        const espera = r.data_envio && r.data_sistema ? Math.max(0, dias(r.data_envio, r.data_sistema)) : null;
        const emAnalise = status === "Em análise" && r.data_envio ? Math.max(0, dias(r.data_envio, hoje.toISOString().slice(0, 10))) : null;
        return { ...r, angariador: nomeBonito(r.angariador) || "Não informado", adm: nomeBonito(r.adm) || "Não informado", subsede: String(r.subsede || "Curitiba").trim(), origemCat: origemDe(r.origem), statusCat: status, tipoCat: tipoDe(r.tipo), mes, espera, emAnalise, nova: norm(r.nova).startsWith("s"),
          parceriaCat: norm(r.nova).startsWith("s") ? "Nova parceria" : norm(r.nova).startsWith("n") ? "Expansão" : "Não informado" };
      });
      prosp = p.map(r => ({ ...r, assistente: nomeBonito(r.assistente), mes: (r.data || "").slice(0, 7) }));
      ativ = a.map(r => ({ ...r, assistente: nomeBonito(r.assistente), atividade: String(r.atividade || "Outras").replace(/^[^\p{L}\d]+/u, "").trim() || "Outras", mes: (r.data || "").slice(0, 7) }));
      const c = await sbc.rpc("termos_carteira").then(r => r.data || [], () => []);
      cart = new Map(c.map(x => [x.cnpj_num, x])); carteiraMes = c[0]?.ultimo_periodo || null;
      vigencias = await lerTodas("termos_vigencia", "subsede,id_empresa,angariador,empresa,cnpj,cnpj_num,obs,vencimento,vencimento_texto").catch(() => []);
      vigencias = vigencias.map(v => ({ ...v, angariador: nomeBonito(v.angariador) || "Não informado", subsede: String(v.subsede || "Curitiba").trim() }));
      const pl = await sbc.from("termos_planilhas").select("subsede,ultima_sync,termos").order("subsede").then(r => r.data || [], () => []);
      const at = await sbc.rpc("termos_atualizacao").then(r => r.data, () => null);
      if (pl.length) $t("tp-atualizado").textContent = `Planilhas: ${pl.map(p => `${p.subsede} (${int(p.termos)} termos · ${p.ultima_sync ? new Date(p.ultima_sync).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"})`).join(" · ")}`;
      else if (at?.ultima_sync) $t("tp-atualizado").textContent = `Planilha de Termos de Parceria · atualizado em ${new Date(at.ultima_sync).toLocaleString("pt-BR")} (${int(at.linhas)} termos).`;
      carregado = true;
      $t("tp-msg").textContent = termos.length ? "" : "Ainda não chegou nenhum termo. Confira se o Apps Script da planilha já rodou (enviarTermos).";
      const res = await (window.sb || sb).rpc("termos_minha_restricao").then(r => r.data || {}, () => ({}));
      const rc = res.consultores || [], rp = res.projetos || [];
      if (rc.length || rp.length) {
        if (!termos.length) $t("tp-msg").textContent = "Nenhum termo seu apareceu. Confira se o seu nome está igual na coluna Angariador da planilha e se o projeto (AG/GE) está preenchido.";
        $t("tp-atualizado").textContent = `Você vê: ${rc.length ? rc.join(", ") : "todos os consultores"} · ${rp.length ? rp.map(p => p === "GE" ? "só Estágio (GE)" : "só Aprendiz (AG)").join(" e ") : "AG e GE"}.`;
        if (rp.length === 1 && [...$t("tp-projeto").options].some(o => o.value === rp[0])) { $t("tp-projeto").value = rp[0]; $t("tp-projeto").disabled = true; renderizar(); }
        if (rc.length === 1) $t("tp-angariador").disabled = true;
      }
      preencherFiltros(); renderizar();
    } catch (e) {
      $t("tp-msg").textContent = /does not exist|schema cache|Could not find/i.test(e.message || "") ? "Falta rodar o SQL termos.sql no Supabase." : "Não foi possível ler os termos: " + (e.message || e);
    }
  }

  function preencherFiltros() {
    const opc = (id, valores, todos) => { const s = $t(id), atual = s.value; s.replaceChildren(new Option(todos, ""), ...valores.map(v => new Option(v.rot || v, v.val ?? v))); if ([...s.options].some(o => o.value === atual)) s.value = atual; };
    const meses = [...new Set(termos.map(r => r.mes).filter(Boolean))].sort().reverse();
    opc("tp-subsede", [...new Set(termos.map(r => r.subsede))].sort((a, b) => a.localeCompare(b, "pt-BR")), "Todas as subsedes");
    opc("tp-mes", meses.map(m => ({ val: m, rot: mesRot(m) })), "Todos os meses");
    opc("tp-angariador", [...new Set(termos.map(r => r.angariador))].sort((a, b) => a.localeCompare(b, "pt-BR")), "Todos");
    opc("tp-adm", [...new Set(termos.map(r => r.adm))].sort((a, b) => a.localeCompare(b, "pt-BR")), "Todas");
  }

  function filtrados(ignorarMes = false) {
    const mes = $t("tp-mes").value, ang = $t("tp-angariador").value, adm = $t("tp-adm").value, proj = $t("tp-projeto").value, org = $t("tp-origem").value, par = $t("tp-parceria").value, sub = $t("tp-subsede").value;
    return termos.filter(r => (!sub || r.subsede === sub) && (ignorarMes || !mes || r.mes === mes) && (!ang || r.angariador === ang) && (!adm || r.adm === adm) && (!proj || r.tipoCat === proj) && (!org || r.origemCat === org) && (!par || r.parceriaCat === par));
  }

  const media = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const mediana = arr => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const diasTxt = v => v == null ? "—" : `${Math.round(v).toLocaleString("pt-BR")} dia${Math.round(v) === 1 ? "" : "s"}`;

  // AG assinados, um por CNPJ (o mais recente), com os jovens da carteira
  function agCarteira(lista) {
    const porCnpj = new Map();
    lista.filter(r => r.tipoCat === "AG" && r.statusCat === "Assinado" && r.cnpj_num).forEach(r => {
      const a = porCnpj.get(r.cnpj_num); if (!a || (r.data_envio || "") > (a.data_envio || "")) porCnpj.set(r.cnpj_num, r);
    });
    return [...porCnpj.values()].map(r => { const c = cart.get(r.cnpj_num) || {}; return { ...r, ativos: c.ativos || 0, contratados: c.contratados || 0, primeiro: c.primeiro_inicio || null, consCart: c.consultor || "" }; });
  }

  function kpi(rot, val, sub, cls = "") { return `<article class="tp-kpi ${cls}"><span>${rot}</span><strong>${val}</strong><small>${sub}</small></article>`; }

  function renderizar() {
    if (!carregado) return;
    const L = filtrados();
    const ass = L.filter(r => r.statusCat === "Assinado"), canc = L.filter(r => r.statusCat === "Cancelado"), anal = L.filter(r => r.statusCat === "Em análise");
    const pro = L.filter(r => r.origemCat === "Prospecção").length, rec = L.filter(r => r.origemCat === "Receptivo").length;
    const esp = ass.map(r => r.espera).filter(v => v != null);
    const ag = agCarteira(L), comJ = ag.filter(r => r.ativos > 0);
    $t("tp-kpis").innerHTML =
      kpi("Termos enviados", int(L.length), `${int(ass.length)} assinados · ${int(anal.length)} em análise · ${int(canc.length)} cancelados · ${int(L.filter(r => temAdesao(r)).length)} com adesão ao Cartão Futuro`) +
      kpi("Nova parceria × expansão", `${int(L.filter(r => r.parceriaCat === "Nova parceria").length)} <em>×</em> ${int(L.filter(r => r.parceriaCat === "Expansão").length)}`, `${pctTxt(L.filter(r => r.parceriaCat === "Nova parceria").length, L.length)} são parceria nova${L.some(r => r.parceriaCat === "Não informado") ? ` · ${int(L.filter(r => r.parceriaCat === "Não informado").length)} sem informar` : ""}`) +
      kpi("Prospecção × receptivo", `${int(pro)} <em>×</em> ${int(rec)}`, `${pctTxt(pro, pro + rec)} vieram de prospecção · ${int(L.length - pro - rec)} aditivos/outros/sem origem`) +
      kpi("Tempo até entrar no sistema", diasTxt(media(esp)), `média dos assinados · metade sai em até ${diasTxt(mediana(esp))}`) +
      kpi("Em análise agora", int(anal.length), anal.length ? `média de ${diasTxt(media(anal.map(r => r.emAnalise).filter(v => v != null)))} esperando · o mais antigo há ${diasTxt(Math.max(...anal.map(r => r.emAnalise || 0)))}` : "nenhum termo parado", anal.some(r => r.emAnalise > 30) ? "alerta" : "") +
      kpi("Termos AG com jovens", `${int(comJ.length)} <em>de ${int(ag.length)}</em>`, `${pctTxt(comJ.length, ag.length)} das empresas AG assinadas têm jovem ativo · ${int(comJ.reduce((t, r) => t + r.ativos, 0))} jovens`, "destaque");
    painelVigencia(); graficoMes(); graficoAngariador(L); graficoCrescimento(); graficoAdesao(); graficoConversao(); tabelaAdm(L); tabelaAnalise(anal); tabelaCarteira(ag); tabelaLinks(L); assistentes();
  }

  function novo(id, cfg) { const cv = $t(id); if (!cv || typeof Chart === "undefined") return; graficos[id]?.destroy?.(); graficos[id] = new Chart(cv, cfg); }
  const dica = { backgroundColor: "#102744", padding: 10, cornerRadius: 8, titleFont: { family: fonte, weight: "800" }, bodyFont: { family: fonte } };
  const legenda = { position: "bottom", labels: { usePointStyle: true, pointStyle: "rectRounded", boxWidth: 10, padding: 14, color: TINTA, font: { family: fonte, weight: "700", size: 11.5 } } };
  const eixoX = { grid: { display: false }, border: { display: false }, ticks: { color: "#5b6b80", font: { family: fonte, weight: "700", size: 11.5 } } };

  function graficoMes() {
    const L = filtrados(true), meses = [...new Set(L.map(r => r.mes).filter(Boolean))].sort();
    const sel = $t("tp-mes").value;
    const tot = meses.map(m => L.filter(r => r.mes === m).length), assM = meses.map(m => L.filter(r => r.mes === m && r.statusCat === "Assinado").length);
    const topo = { id: "tpTopo", afterDatasetsDraw(ch) {
      const { ctx } = ch, ult = ch.getDatasetMeta(ch.data.datasets.length - 1);
      ctx.save(); ctx.textAlign = "center"; ctx.fillStyle = TINTA;
      meses.forEach((m, i) => { let y = Infinity; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) y = Math.min(y, el.y); }); const x = ult.data[i]?.x; if (x == null || !Number.isFinite(y)) return;
        ctx.font = `900 13px ${fonte}`; ctx.fillText(int(tot[i]), x, y - 20); ctx.font = `700 10.5px ${fonte}`; ctx.fillStyle = "#16835b"; ctx.fillText(`${int(assM[i])} assin.`, x, y - 7); ctx.fillStyle = TINTA; });
      ctx.restore(); } };
    const S = separacao();
    $t("tp-g-mes-titulo").textContent = S.rot === "nova" ? "Termos por mês · nova parceria × expansão" : "Termos por mês e origem";
    novo("tp-g-mes", { type: "bar", data: { labels: meses.map(mesRot), datasets: S.cats.map(o => ({ label: o, data: meses.map(m => L.filter(r => r.mes === m && S.de(r) === o).length), backgroundColor: meses.map(m => !sel || sel === m ? S.cor[o] : S.cor[o] + "55"), borderRadius: 4, borderSkipped: false, maxBarThickness: 54 })) },
      plugins: [topo],
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 34 } }, scales: { x: { ...eixoX, stacked: true }, y: { stacked: true, display: false, grace: "12%" } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 6, color: "#fff", font: { family: fonte, weight: "800", size: 10.5 } }, tooltip: { ...dica, mode: "index", callbacks: { footer: it => `Total: ${int(tot[it[0].dataIndex])} · assinados: ${int(assM[it[0].dataIndex])}` } } } } });
  }

  function graficoAngariador(L) {
    const angs = [...new Set(L.map(r => r.angariador))].map(a => ({ a, n: L.filter(r => r.angariador === a).length })).sort((x, y) => y.n - x.n);
    const caixa = $t("tp-g-ang-caixa"); if (caixa) caixa.style.height = `${Math.max(220, angs.length * 34 + 60)}px`;
    const S = separacao();
    $t("tp-g-ang-nota").textContent = S.rot === "nova" ? "Nova parceria × expansão de cada consultor · ao lado, o total e o % de parceria nova." : "Prospecção × receptivo de cada consultor · ao lado, o total e o % de prospecção.";
    novo("tp-g-ang", { type: "bar", data: { labels: angs.map(x => x.a), datasets: S.cats.map(o => ({ label: o, data: angs.map(x => L.filter(r => r.angariador === x.a && S.de(r) === o).length), backgroundColor: S.cor[o], borderRadius: 4, borderSkipped: false, barThickness: 20 })) },
      plugins: [{ id: "tpFim", afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textBaseline = "middle"; ctx.font = `800 11.5px ${fonte}`; ctx.fillStyle = TINTA;
        angs.forEach((x, i) => { let xm = 0, y = 0; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { xm = Math.max(xm, el.x); y = el.y; } });
          const p = L.filter(r => r.angariador === x.a && S.de(r) === S.destaque).length; ctx.fillText(`${int(x.n)}  ·  ${pctTxt(p, x.n)} ${S.rot}`, xm + 8, y); }); ctx.restore(); } }],
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, layout: { padding: { right: 110 } }, scales: { x: { stacked: true, display: false }, y: { ...eixoX, stacked: true, ticks: { ...eixoX.ticks, color: TINTA } } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 5, color: "#fff", font: { family: fonte, weight: "800", size: 10.5 } }, tooltip: { ...dica, mode: "index" } } } });
  }

  function graficoCrescimento() {
    const L = filtrados(true).filter(r => r.statusCat === "Assinado"), meses = [...new Set(L.map(r => r.mes).filter(Boolean))].sort();
    const modo = $t("tp-cresc-modo").value;
    const angs = [...new Set(L.map(r => r.angariador))].filter(a => a !== "Não informado").sort((a, b) => L.filter(r => r.angariador === b).length - L.filter(r => r.angariador === a).length);
    const pal = ["#245b91", "#2bb3a3", "#e29a2d", "#d6574f", "#9b6bd6", "#1f9d6b", "#c9a227", "#e57aa6", "#5b8fd6"];
    novo("tp-g-cresc", { type: "line", data: { labels: meses.map(mesRot), datasets: angs.map((a, k) => { let s = 0; const v = meses.map(m => { const n = L.filter(r => r.angariador === a && r.mes === m).length; s += n; return modo === "acum" ? s : n; });
        return { label: a, data: v, borderColor: pal[k % pal.length], backgroundColor: pal[k % pal.length], borderWidth: 2.5, tension: .35, pointRadius: 2.5, pointHoverRadius: 6 }; }) },
      options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "nearest", intersect: false }, layout: { padding: { right: 110, top: 22 } },
        scales: { x: eixoX, y: { display: false, beginAtZero: true, grace: "8%" } },
        plugins: { legend: { ...legenda, labels: { ...legenda.labels, pointStyle: "circle", boxWidth: 8 } },
          // rótulo em todos os meses (com várias linhas, o Chart esconde os que ficariam um em cima do outro)
          datalabels: { display: "auto", clamp: true,
            align: c => c.dataIndex === c.dataset.data.length - 1 ? "right" : "top", anchor: "center", offset: c => c.dataIndex === c.dataset.data.length - 1 ? 6 : 4,
            color: c => c.dataset.borderColor, font: c => ({ family: fonte, weight: "800", size: c.dataIndex === c.dataset.data.length - 1 ? 11.5 : 10.5 }),
            formatter: (v, c) => { const fim = c.dataIndex === c.dataset.data.length - 1, ant = c.dataset.data[c.dataIndex - 1];
              const mais = modo === "acum" && angs.length <= 2 && ant != null && v - ant > 0 ? ` (+${int(v - ant)})` : "";
              return fim ? `${c.dataset.label} ${int(v)}${mais}` : `${int(v)}${mais}`; } },
          tooltip: { ...dica, callbacks: { label: x => ` ${x.dataset.label}: ${int(x.raw)} ${modo === "acum" ? "no ano" : "no mês"}` } } } } });
  }

  // VIGÊNCIA: empresas da aba de vigência ordenadas pelo vencimento + termos que falam em vigência e não estão na aba
  function painelVigencia() {
    const sub = $t("tp-subsede").value, ang = $t("tp-angariador").value;
    const V = vigencias.filter(v => (!sub || v.subsede === sub) && (!ang || v.angariador === ang));
    const hojeIso = hoje.toISOString().slice(0, 10);
    const faltam = v => v.vencimento ? dias(hojeIso, v.vencimento) : null;
    const lista = [...V].sort((a, b) => (a.vencimento || "9999").localeCompare(b.vencimento || "9999"));
    const chipV = v => { const f = faltam(v); if (f == null) return `<span class="tp-tag cinza">sem data</span>`; if (f < 0) return `<span class="tp-tag vermelho">vencido há ${int(-f)} dias</span>`;
      return `<span class="tp-tag ${f <= 90 ? "vermelho" : f <= 180 ? "laranja" : "verde"}">vence em ${f > 60 ? `${int(Math.round(f / 30.4))} meses` : `${int(f)} dias`}</span>`; };
    $t("tp-vig").innerHTML = tabela([{ t: "Vencimento" }, { t: "Situação" }, { t: "Empresa" }, { t: "CNPJ" }, { t: "Angariador" }, { t: "Subsede" }, { t: "Vigência" }, { t: "Termo" }],
      lista.map(v => { const t = termos.filter(r => r.cnpj_num && r.cnpj_num === v.cnpj_num).sort((a, b) => (b.data_envio || "").localeCompare(a.data_envio || ""))[0];
        return [v.vencimento ? dataBR(v.vencimento) : esc(v.vencimento_texto || "—"), chipV(v), `<strong>${esc(v.empresa)}</strong>`, esc(v.cnpj || ""), esc(v.angariador), esc(v.subsede), esc(v.obs || ""), t ? linkCtk(t) : "—"]; }),
      "Nenhuma empresa na aba de vigência com estes filtros.");
    // termos cuja linha fala em vigência (OBS, link ou adesão) e o CNPJ não está na aba de vigência
    const naAba = new Set(vigencias.map(v => v.cnpj_num).filter(Boolean));
    const fora = termos.filter(r => (!sub || r.subsede === sub) && (!ang || r.angariador === ang) && /vig[eê]ncia/i.test(`${r.obs || ""} ${r.link || ""} ${r.adesao_link || ""}`) && !(r.cnpj_num && naAba.has(r.cnpj_num)));
    const venc90 = V.filter(v => { const f = faltam(v); return f != null && f <= 90; }).length;
    $t("tp-vig-alerta").innerHTML = (venc90 ? `<p class="tp-tag vermelho tp-aviso">⚠ ${int(venc90)} termo(s) vencido(s) ou vencendo em até 90 dias.</p>` : "") +
      (fora.length ? `<div class="tp-aviso-caixa"><strong>⚠ ${int(fora.length)} termo(s) falam em vigência mas a empresa não está na aba "Empresas com Vigência no Termo":</strong>
        <ul>${fora.map(r => `<li>${esc(r.empresa)} (${esc(r.cnpj || "sem CNPJ")}) · ${esc(r.angariador)} · ${esc(r.subsede)} · enviado ${dataBR(r.data_envio)} — <em>${esc(String(`${r.obs || ""} ${r.adesao_link || ""}`).match(/[^.;]*vig[eê]ncia[^.;]*/i)?.[0] || "vigência")}</em> ${linkCtk(r)}</li>`).join("")}</ul>
        <small>Cadastre essas empresas na aba de vigência com a data de vencimento para entrarem no controle.</small></div>` : `<p class="tp-vazio">✔ Nenhum termo falando em vigência fora da aba de vigência.</p>`);
  }

  // ADESÃO AO CARTÃO FUTURO: termos com adesão por mês, angariador ou subsede (empilhado pelo status)
  function graficoAdesao() {
    const por = $t("tp-ades-por")?.value || "mes";
    const base = por === "mes" ? filtrados(true) : filtrados();
    const chave = r => por === "mes" ? r.mes : por === "ang" ? r.angariador : r.subsede;
    let grupos = [...new Set(base.map(chave).filter(Boolean))];
    grupos = por === "mes" ? grupos.sort() : grupos.sort((a, b) => base.filter(r => chave(r) === b && temAdesao(r)).length - base.filter(r => chave(r) === a && temAdesao(r)).length);
    const tot = grupos.map(g => base.filter(r => chave(r) === g).length), ades = grupos.map(g => base.filter(r => chave(r) === g && temAdesao(r)).length);
    const sts = [["Assinado", "#e29a2d"], ["Em análise", "#f3c98b"], ["Cancelado", "#d6574f"], ["Sem status", "#c3cbd6"]];
    const sel = $t("tp-mes").value;
    const caixa = $t("tp-g-ades-caixa"); if (caixa) caixa.style.height = "300px";
    novo("tp-g-ades", { type: "bar",
      data: { labels: grupos.map(g => por === "mes" ? mesRot(g) : g), datasets: sts.map(([st, cor]) => ({ label: st, data: grupos.map(g => base.filter(r => chave(r) === g && temAdesao(r) && r.statusCat === st).length),
        backgroundColor: grupos.map(g => por === "mes" && sel && g !== sel ? cor + "55" : cor), borderRadius: 4, borderSkipped: false, maxBarThickness: 54 })) },
      plugins: [{ id: "tpAdes", afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textAlign = "center";
        grupos.forEach((g, i) => { let y = Infinity, x = null; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { y = Math.min(y, el.y); x = el.x; } }); if (x == null) return;
          ctx.fillStyle = TINTA; ctx.font = `900 12.5px ${fonte}`; ctx.fillText(int(ades[i]), x, y - 20); ctx.fillStyle = "#a8620a"; ctx.font = `800 10.5px ${fonte}`; ctx.fillText(`${pctTxt(ades[i], tot[i])} dos termos`, x, y - 7); }); ctx.restore(); } }],
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 36 } },
        scales: { x: { ...eixoX, stacked: true }, y: { stacked: true, display: false, grace: "14%" } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 3, color: "#fff", font: { family: fonte, weight: "800", size: 10.5 } },
          tooltip: { ...dica, mode: "index", callbacks: { footer: it => { const i = it[0].dataIndex; return `${int(ades[i])} de ${int(tot[i])} termos com adesão (${pctTxt(ades[i], tot[i])})`; } } } } } });
  }

  // Empresas AG fechadas (assinadas) que já têm jovem ativo × ainda sem jovem, por mês do termo ou por angariador.
  function graficoConversao() {
    const por = $t("tp-conv-por")?.value || "mes";
    const base = agCarteira(por === "mes" ? filtrados(true) : filtrados());
    const grupos = por === "mes"
      ? [...new Set(base.map(r => r.mes).filter(Boolean))].sort().map(m => ({ k: m, rot: mesRot(m), R: base.filter(r => r.mes === m) }))
      : [...new Set(base.map(r => r.angariador))].map(a => ({ k: a, rot: a, R: base.filter(r => r.angariador === a) })).sort((x, y) => y.R.length - x.R.length);
    const com = grupos.map(g => g.R.filter(r => r.ativos > 0).length), sem = grupos.map(g => g.R.filter(r => r.ativos === 0).length);
    const jov = grupos.map(g => g.R.reduce((t, r) => t + (r.ativos || 0), 0));
    const sel = $t("tp-mes").value;
    const topo = { id: "tpConv", afterDatasetsDraw(ch) {
      const { ctx } = ch, m0 = ch.getDatasetMeta(0), m1 = ch.getDatasetMeta(1);
      ctx.save(); ctx.textAlign = "center";
      grupos.forEach((g, i) => { const a = m0.data[i], b = m1.data[i]; if (!a || !b) return; const y = Math.min(a.y, b.y), tot = com[i] + sem[i];
        ctx.fillStyle = TINTA; ctx.font = `900 12.5px ${fonte}`; ctx.fillText(`${int(com[i])} de ${int(tot)} · ${pctTxt(com[i], tot)}`, a.x, y - 22);
        ctx.fillStyle = "#16835b"; ctx.font = `800 10.5px ${fonte}`; ctx.fillText(`${int(jov[i])} jovens`, a.x, y - 8); });
      ctx.restore(); } };
    const fraco = (cor, i) => por === "mes" && sel && grupos[i].k !== sel ? cor + "55" : cor;
    novo("tp-g-conv", { type: "bar",
      data: { labels: grupos.map(g => g.rot), datasets: [
        { label: "Com jovem ativo", data: com, backgroundColor: grupos.map((_, i) => fraco("#1f9d6b", i)), borderRadius: 5, borderSkipped: false, maxBarThickness: 56 },
        { label: "Ainda sem jovem", data: sem, backgroundColor: grupos.map((_, i) => fraco("#c3cbd6", i)), borderRadius: 5, borderSkipped: false, maxBarThickness: 56 }] },
      plugins: [topo],
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 40 } },
        scales: { x: { ...eixoX, stacked: true }, y: { stacked: true, display: false, grace: "14%" } },
        plugins: { legend: legenda,
          datalabels: { display: c => c.dataset.data[c.dataIndex] >= 3, color: c => c.datasetIndex ? "#5b6b80" : "#fff", font: { family: fonte, weight: "800", size: 11 } },
          tooltip: { ...dica, mode: "index", callbacks: { footer: it => { const i = it[0].dataIndex; return `${int(jov[i])} jovens ativos nessas empresas`; } } } } } });
  }

  function tabela(cabs, linhas, vazio = "Nada para mostrar com estes filtros.") {
    if (!linhas.length) return `<p class="tp-vazio">${vazio}</p>`;
    return `<table><thead><tr>${cabs.map(c => `<th class="${c.n ? "n" : ""}">${c.t}</th>`).join("")}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map((v, i) => `<td class="${cabs[i].n ? "n" : ""}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }

  function tabelaAdm(L) {
    const adms = [...new Set(L.map(r => r.adm))].map(a => { const R = L.filter(r => r.adm === a); const esp = R.filter(r => r.statusCat === "Assinado").map(r => r.espera).filter(v => v != null);
      return { a, n: R.length, ass: R.filter(r => r.statusCat === "Assinado").length, an: R.filter(r => r.statusCat === "Em análise").length, canc: R.filter(r => r.statusCat === "Cancelado").length, med: media(esp), ag: R.filter(r => r.tipoCat === "AG").length, ge: R.filter(r => r.tipoCat === "GE").length }; }).sort((x, y) => y.n - x.n);
    const max = Math.max(1, ...adms.map(x => x.n));
    $t("tp-adm-tabela").innerHTML = tabela([{ t: "Administrativa" }, { t: "Termos", n: 1 }, { t: "" }, { t: "AG · GE", n: 1 }, { t: "Assinados", n: 1 }, { t: "Em análise", n: 1 }, { t: "Cancelados", n: 1 }, { t: "Média até o sistema", n: 1 }],
      adms.map(x => [`<strong>${esc(x.a)}</strong>`, `<strong>${int(x.n)}</strong>`, `<div class="tp-barra"><i style="width:${x.n / max * 100}%"></i></div>`, `${int(x.ag)} · ${int(x.ge)}`, int(x.ass), x.an ? `<span class="tp-tag laranja">${int(x.an)}</span>` : "0", int(x.canc), diasTxt(x.med)]));
  }

  const linkCtk = r => /^https?:\/\//i.test(r.link || "") ? `<a class="tp-link" href="${esc(r.link)}" target="_blank" rel="noopener">Abrir ↗</a>` : (r.link ? `<span class="tp-vazio" title="${esc(r.link)}">sem link</span>` : "—");
  const temAdesao = r => !!String(r.adesao_link || "").trim();
  const linkAdesao = r => /^https?:\/\//i.test(r.adesao_link || "") ? `<a class="tp-link cf" href="${esc(r.adesao_link)}" target="_blank" rel="noopener" title="Termo de adesão ao Cartão Futuro · ${esc(r.status || "")}">Adesão ↗</a>` : (r.adesao_link ? `<span class="tp-vazio" title="${esc(r.adesao_link)}">ver obs.</span>` : "—");

  function tabelaLinks(L) {
    const q = norm($t("tp-link-busca")?.value || ""), qn = q.replace(/\D/g, "");
    const lista = L.filter(r => !q || norm(`${r.empresa} ${r.angariador} ${r.id_empresa || ""} ${r.cnpj || ""}`).includes(q) || (qn.length >= 4 && (r.cnpj_num || "").includes(qn)))
      .sort((a, b) => (b.data_envio || "").localeCompare(a.data_envio || ""));
    $t("tp-links").innerHTML = tabela([{ t: "ID" }, { t: "Subsede" }, { t: "Empresa" }, { t: "CNPJ" }, { t: "Angariador" }, { t: "Projeto" }, { t: "Nova ou expansão" }, { t: "Status" }, { t: "Enviado em" }, { t: "Termo" }, { t: "Adesão Cartão Futuro" }],
      lista.slice(0, 300).map(r => [esc(r.id_empresa || ""), esc(r.subsede), esc(r.empresa), esc(r.cnpj || ""), esc(r.angariador), r.tipoCat || "—", r.parceriaCat, `<span class="tp-tag ${r.statusCat === "Assinado" ? "verde" : r.statusCat === "Cancelado" ? "vermelho" : r.statusCat === "Em análise" ? "laranja" : "cinza"}">${esc(r.status || "sem status")}</span>`, dataBR(r.data_envio), linkCtk(r), linkAdesao(r)]),
      q ? "Nenhum termo encontrado com essa busca." : undefined) + (lista.length > 300 ? `<p class="tp-vazio">Mostrando os 300 mais recentes de ${int(lista.length)} · use a busca para achar os outros.</p>` : "");
  }

  function tabelaAnalise(anal) {
    const lista = [...anal].sort((a, b) => (b.emAnalise || 0) - (a.emAnalise || 0));
    $t("tp-analise").innerHTML = tabela([{ t: "Empresa" }, { t: "CNPJ" }, { t: "Angariador" }, { t: "Administrativa" }, { t: "Projeto" }, { t: "Status" }, { t: "Enviado em" }, { t: "Dias em análise", n: 1 }, { t: "Contraktor" }],
      lista.map(r => [esc(r.empresa), esc(r.cnpj || ""), esc(r.angariador), esc(r.adm), r.tipoCat || "—", esc(r.status || ""), dataBR(r.data_envio), `<span class="tp-tag ${r.emAnalise > 30 ? "vermelho" : r.emAnalise > 15 ? "laranja" : "verde"}">${diasTxt(r.emAnalise)}</span>`, linkCtk(r)]), "Nenhum termo em análise com estes filtros. 🎉");
  }

  function tabelaCarteira(ag) {
    $t("tp-cart-nota").textContent = `Termos de Aprendiz assinados (um por CNPJ), cruzados pelo CNPJ com a Carteira dos Consultores${carteiraMes ? ` de ${mesRot(String(carteiraMes).slice(0, 7))}` : ""}. Estágio ainda não tem CNPJ na carteira.`;
    let lista = ag; if (filtroCart.v === "com") lista = ag.filter(r => r.ativos > 0); if (filtroCart.v === "sem") lista = ag.filter(r => r.ativos === 0);
    lista = [...lista].sort((a, b) => (b.data_envio || "").localeCompare(a.data_envio || ""));
    $t("tp-carteira").innerHTML = tabela([{ t: "Empresa" }, { t: "CNPJ" }, { t: "Angariador" }, { t: "Termo enviado" }, { t: "Jovens ativos", n: 1 }, { t: "Contratados em 2026", n: 1 }, { t: "1º jovem em 2026" }, { t: "Dias até o 1º jovem", n: 1 }],
      lista.map(r => [esc(r.empresa), esc(r.cnpj || ""), esc(r.angariador), dataBR(r.data_envio), r.ativos ? `<span class="tp-tag verde">${int(r.ativos)}</span>` : `<span class="tp-tag cinza">sem jovem</span>`, int(r.contratados), dataBR(r.primeiro),
        r.primeiro && r.data_envio && r.primeiro >= r.data_envio ? diasTxt(dias(r.data_envio, r.primeiro)) : "—"]));
  }

  function assistentes() {
    const mes = $t("tp-mes").value;
    const P = prosp.filter(r => !mes || r.mes === mes), A = ativ.filter(r => !mes || r.mes === mes);
    const nomes = [...new Set([...P, ...A].map(r => r.assistente).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    $t("tp-ass-kpis").innerHTML = nomes.map(n => { const p = P.filter(r => r.assistente === n), a = A.filter(r => r.assistente === n);
      const fech = p.filter(r => norm(r.resultado).includes("fechad")).length, reun = p.filter(r => /reuni|meet/.test(norm(r.resultado))).length;
      return kpi(n, `${int(p.length)} <em>prospecções</em>`, `${int(fech)} parcerias fechadas · ${int(reun)} reuniões · ${int(a.reduce((t, r) => t + (Number(r.quantidade) || 0), 0))} outras atividades`); }).join("") || `<p class="tp-vazio">Sem atividades das assistentes neste mês.</p>`;
    const res = [...new Set(P.map(r => r.resultado || "Sem resultado"))].sort((a, b) => P.filter(r => (r.resultado || "Sem resultado") === b).length - P.filter(r => (r.resultado || "Sem resultado") === a).length);
    const pal = ["#245b91", "#2bb3a3", "#e29a2d", "#9b6bd6", "#d6574f"];
    novo("tp-g-prosp", { type: "bar", data: { labels: res, datasets: nomes.map((n, k) => ({ label: n, data: res.map(x => P.filter(r => r.assistente === n && (r.resultado || "Sem resultado") === x).length), backgroundColor: pal[k % pal.length], borderRadius: 5, borderSkipped: false, barThickness: 18 })) },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true, display: false, grace: "10%" }, y: { ...eixoX, stacked: true, ticks: { ...eixoX.ticks, color: TINTA } } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] > 0, color: "#fff", font: { family: fonte, weight: "800", size: 11 } }, tooltip: { ...dica, mode: "index" } } } });
    const tipos = [...new Set(A.map(r => r.atividade))].map(t => ({ t, q: A.filter(r => r.atividade === t).reduce((s, r) => s + (Number(r.quantidade) || 0), 0) })).sort((a, b) => b.q - a.q);
    novo("tp-g-ativ", { type: "bar", data: { labels: tipos.map(x => x.t), datasets: nomes.map((n, k) => ({ label: n, data: tipos.map(x => A.filter(r => r.assistente === n && r.atividade === x.t).reduce((s, r) => s + (Number(r.quantidade) || 0), 0)), backgroundColor: pal[k % pal.length], borderRadius: 5, borderSkipped: false, barThickness: 18 })) },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true, display: false, grace: "10%" }, y: { ...eixoX, stacked: true, ticks: { ...eixoX.ticks, color: TINTA } } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] > 0, color: "#fff", font: { family: fonte, weight: "800", size: 11 } }, tooltip: { ...dica, mode: "index" } } } });
    $t("tp-prosp-tabela").innerHTML = tabela([{ t: "Data" }, { t: "Assistente" }, { t: "Consultora" }, { t: "Empresa" }, { t: "CNPJ" }, { t: "Resultado" }, { t: "Motivo / retorno" }],
      [...P].sort((a, b) => (b.data || "").localeCompare(a.data || "")).map(r => [dataBR(r.data), esc(r.assistente), esc(r.consultora), esc(r.empresa), esc(r.cnpj || ""), `<span class="tp-tag ${norm(r.resultado).includes("fechad") ? "verde" : "cinza"}">${esc(r.resultado || "—")}</span>`, esc(r.motivo || "")]));
  }

  // Relatório PDF com os filtros escolhidos (subsede, consultor, mês...): abre uma página pronta e a janela de impressão
  function relatorioPdf() {
    if (!carregado) return;
    const L = filtrados(), ag = agCarteira(L), anal = L.filter(r => r.statusCat === "Em análise").sort((a, b) => (b.emAnalise || 0) - (a.emAnalise || 0));
    const filtros = [["Subsede", "tp-subsede"], ["Mês", "tp-mes"], ["Angariador", "tp-angariador"], ["Administrativa", "tp-adm"], ["Projeto", "tp-projeto"], ["Origem", "tp-origem"], ["Nova ou expansão", "tp-parceria"]]
      .map(([n, id]) => { const s = $t(id); return s && s.value ? `${n}: ${s.options[s.selectedIndex].text}` : null; }).filter(Boolean);
    const titulo = $t("tp-angariador").value ? `Termos de Parceria — ${$t("tp-angariador").value}` : $t("tp-subsede").value ? `Termos de Parceria — ${$t("tp-subsede").value}` : "Termos de Parceria — todas as subsedes";
    const img = id => { const c = $t(id); try { return c && c.width ? `<img src="${c.toDataURL("image/png")}">` : ""; } catch { return ""; } };
    const ass = L.filter(r => r.statusCat === "Assinado"), esp = ass.map(r => r.espera).filter(v => v != null);
    const pro = L.filter(r => r.origemCat === "Prospecção").length, rec = L.filter(r => r.origemCat === "Receptivo").length;
    const nova = L.filter(r => r.parceriaCat === "Nova parceria").length, exp = L.filter(r => r.parceriaCat === "Expansão").length;
    const comJ = ag.filter(r => r.ativos > 0);
    const k = (rot, val, sub) => `<div class="k"><span>${rot}</span><b>${val}</b><small>${sub}</small></div>`;
    const tab = (cabs, linhas) => linhas.length ? `<table><thead><tr>${cabs.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map(v => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table>` : `<p class="v">Nada neste filtro.</p>`;
    const angs = [...new Set(L.map(r => r.angariador))].map(a => { const R = L.filter(r => r.angariador === a); return { a, n: R.length, ass: R.filter(r => r.statusCat === "Assinado").length, p: R.filter(r => r.origemCat === "Prospecção").length, nv: R.filter(r => r.parceriaCat === "Nova parceria").length, ag: agCarteira(R).filter(r => r.ativos > 0).length }; }).sort((x, y) => y.n - x.n);
    const lk = (u, t) => /^https?:\/\//i.test(u || "") ? `<a href="${esc(u)}">${t}</a>` : (u ? esc(u) : "—");
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(titulo)}</title><style>
      @page{size:A4;margin:12mm} body{font-family:Manrope,"Segoe UI",Arial,sans-serif;color:#17365d;margin:0;font-size:11px}
      h1{font-size:20px;margin:0} h2{font-size:14px;margin:18px 0 6px;border-left:4px solid #245b91;padding-left:8px;page-break-after:avoid}
      .sub{color:#6b7a8f;margin:4px 0 12px} .ks{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
      .k{border:1px solid #e1e7ef;border-radius:10px;padding:8px 10px} .k span{display:block;font-size:10px;font-weight:700;color:#5b6b80}.k b{font-size:19px}.k small{display:block;color:#6b7a8f}
      img{width:100%;max-height:300px;object-fit:contain;page-break-inside:avoid} .g2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
      table{width:100%;border-collapse:collapse;margin-top:4px;page-break-inside:auto} th{background:#f2f5fa;text-align:left;font-size:9.5px;text-transform:uppercase;padding:5px}
      td{border-top:1px solid #eef2f8;padding:4px 5px;vertical-align:top} tr{page-break-inside:avoid} a{color:#245b91} .v{color:#6b7a8f}
      .dica{background:#e8f0fe;padding:8px 12px;border-radius:8px;margin-bottom:10px;font-size:12px} @media print{.dica{display:none}}
    </style></head><body>
      <p class="dica">Na janela de impressão, escolha <b>Salvar como PDF</b> em “Destino”.</p>
      <h1>${esc(titulo)}</h1>
      <p class="sub">${filtros.length ? esc(filtros.join(" · ")) : "Sem filtros"} · gerado em ${new Date().toLocaleString("pt-BR")} · Portal BI GERAR</p>
      <div class="ks">
        ${k("Termos enviados", int(L.length), `${int(ass.length)} assinados · ${int(L.filter(r => r.statusCat === "Em análise").length)} em análise · ${int(L.filter(r => r.statusCat === "Cancelado").length)} cancelados`)}
        ${k("Nova parceria × expansão", `${int(nova)} × ${int(exp)}`, `${pctTxt(nova, L.length)} parceria nova`)}
        ${k("Prospecção × receptivo", `${int(pro)} × ${int(rec)}`, `${pctTxt(pro, pro + rec)} prospecção`)}
        ${k("Tempo até o sistema", diasTxt(media(esp)), `metade em até ${diasTxt(mediana(esp))}`)}
        ${k("Adesão ao Cartão Futuro", int(L.filter(r => temAdesao(r)).length), "termos com adesão (mesmo status do termo)")}
        ${k("AG com jovem ativo", `${int(comJ.length)} de ${int(ag.length)}`, `${pctTxt(comJ.length, ag.length)} · ${int(comJ.reduce((t, r) => t + r.ativos, 0))} jovens`)}
      </div>
      <h2>Termos por mês</h2>${img("tp-g-mes")}
      <div class="g2"><div><h2>Por angariador</h2>${img("tp-g-ang")}</div><div><h2>Crescimento por consultor</h2>${img("tp-g-cresc")}</div></div>
      <h2>Adesão ao Cartão Futuro</h2>${img("tp-g-ades")}
      <h2>Empresas AG fechadas × jovens ativos</h2>${img("tp-g-conv")}
      <h2>Vigência dos termos</h2>${tab(["Vencimento", "Empresa", "CNPJ", "Angariador", "Vigência"], vigencias.filter(v => (!$t("tp-subsede").value || v.subsede === $t("tp-subsede").value) && (!$t("tp-angariador").value || v.angariador === $t("tp-angariador").value)).sort((a, b) => (a.vencimento || "9999").localeCompare(b.vencimento || "9999")).map(v => [v.vencimento ? dataBR(v.vencimento) : esc(v.vencimento_texto || "—"), esc(v.empresa), esc(v.cnpj || ""), esc(v.angariador), esc(v.obs || "")]))}
      <h2>Resumo por angariador</h2>${tab(["Angariador", "Termos", "Assinados", "Prospecção", "Nova parceria", "AG com jovem"], angs.map(x => [esc(x.a), int(x.n), int(x.ass), `${int(x.p)} (${pctTxt(x.p, x.n)})`, `${int(x.nv)} (${pctTxt(x.nv, x.n)})`, int(x.ag)]))}
      <h2>Termos em análise</h2>${tab(["Empresa", "Angariador", "Projeto", "Status", "Enviado", "Dias", "Termo", "Adesão"], anal.map(r => [esc(r.empresa), esc(r.angariador), r.tipoCat || "—", esc(r.status || ""), dataBR(r.data_envio), int(r.emAnalise), lk(r.link, "abrir"), lk(r.adesao_link, "abrir")]))}
      <h2>Termos AG × jovens na Carteira</h2>${tab(["Empresa", "CNPJ", "Angariador", "Termo enviado", "Jovens ativos", "Contratados em 2026"], [...ag].sort((a, b) => b.ativos - a.ativos).map(r => [esc(r.empresa), esc(r.cnpj || ""), esc(r.angariador), dataBR(r.data_envio), r.ativos ? int(r.ativos) : "sem jovem", int(r.contratados)]))}
      <h2>Todos os termos</h2>${tab(["Enviado", "Empresa", "Angariador", "Projeto", "Origem", "Nova/expansão", "Status", "Termo", "Adesão"], [...L].sort((a, b) => (b.data_envio || "").localeCompare(a.data_envio || "")).map(r => [dataBR(r.data_envio), esc(r.empresa), esc(r.angariador), r.tipoCat || "—", r.origemCat, r.parceriaCat, esc(r.status || ""), lk(r.link, "abrir"), lk(r.adesao_link, "abrir")]))}
    </body></html>`;
    const w = window.open("", "_blank");
    if (!w) { alert("O navegador bloqueou a janela. Libere os pop-ups do portal e tente de novo."); return; }
    w.document.write(html); w.document.close();
    setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 500);
  }

  function exportar() {
    if (!carregado || typeof window.baixarExcel !== "function") return;
    const L = filtrados(), ag = agCarteira(L);
    window.baixarExcel(`termos-de-parceria${$t("tp-mes").value ? "-" + $t("tp-mes").value : ""}.xlsx`, [
      { nome: "Termos", titulo: "Termos de Parceria", colunas: [{ titulo: "Mês" }, { titulo: "ID empresa" }, { titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Angariador" }, { titulo: "Administrativa" }, { titulo: "Projeto" }, { titulo: "Origem" }, { titulo: "Nova ou expansão" }, { titulo: "Status" }, { titulo: "Enviado em" }, { titulo: "No sistema em" }, { titulo: "Dias até o sistema", tipo: "inteiro" }, { titulo: "Dias em análise", tipo: "inteiro" }, { titulo: "Link Contraktor" }, { titulo: "Adesão Cartão Futuro" }, { titulo: "Subsede" }],
        linhas: L.map(r => [mesRot(r.mes), r.id_empresa || "", r.empresa, r.cnpj, r.angariador, r.adm, r.tipoCat, r.origemCat, r.parceriaCat, r.status, dataBR(r.data_envio), dataBR(r.data_sistema), r.espera ?? "", r.emAnalise ?? "", r.link || "", r.adesao_link || "", r.subsede]) },
      { nome: "AG x Carteira", titulo: "Termos AG assinados × jovens na carteira", colunas: [{ titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Angariador" }, { titulo: "Termo enviado" }, { titulo: "Jovens ativos", tipo: "inteiro" }, { titulo: "Contratados em 2026", tipo: "inteiro" }, { titulo: "1º jovem em 2026" }],
        linhas: ag.map(r => [r.empresa, r.cnpj, r.angariador, dataBR(r.data_envio), r.ativos, r.contratados, dataBR(r.primeiro)]) },
      { nome: "Vigência", titulo: "Empresas com vigência no termo", colunas: [{ titulo: "Vencimento" }, { titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Angariador" }, { titulo: "Subsede" }, { titulo: "Vigência" }],
        linhas: [...vigencias].sort((a, b) => (a.vencimento || "9999").localeCompare(b.vencimento || "9999")).map(v => [v.vencimento ? dataBR(v.vencimento) : (v.vencimento_texto || ""), v.empresa, v.cnpj, v.angariador, v.subsede, v.obs || ""]) },
      { nome: "Assistentes", titulo: "Prospecção das assistentes", colunas: [{ titulo: "Data" }, { titulo: "Assistente" }, { titulo: "Consultora" }, { titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Resultado" }, { titulo: "Motivo" }],
        linhas: prosp.map(r => [dataBR(r.data), r.assistente, r.consultora, r.empresa, r.cnpj, r.resultado, r.motivo]) }
    ]);
  }

  window.configurarTermos = () => configurar().catch(e => console.error("Termos:", e));
})();

/* =====================================================================
   RECEPTIVOS + FÉRIAS — planilha "Receptivos e Indicações" (Apps Script)
   Mesmo acesso da tela de Termos (admin ou termos_acessos).
===================================================================== */
(() => {
  const $r = id => document.getElementById(id);
  const norm = v => String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const int = v => Math.round(Number(v) || 0).toLocaleString("pt-BR");
  const pctTxt = (a, b) => b > 0 ? `${(a / b * 100).toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%` : "—";
  const CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const mesRot = m => m ? `${CURTO[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}` : "—";
  const dt = s => new Date(s + "T12:00:00");
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const dataBR = s => s ? dt(s).toLocaleDateString("pt-BR") : "—";
  const diaSem = s => s ? dt(s).toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "") : "";
  const dias = (a, b) => Math.round((dt(b) - dt(a)) / 864e5);
  const somaDias = (s, n) => { const d = dt(s); d.setDate(d.getDate() + n); return iso(d); };
  const hoje = iso(new Date());
  const fonte = "Manrope, 'Segoe UI', Arial, sans-serif", TINTA = "#17365d";
  const RES = { "Ganho": "#1f9d6b", "Negociação": "#e29a2d", "Perdido": "#d6574f", "Sem cor": "#c3cbd6" };
  const nomeBonito = s => String(s || "").toLowerCase().replace(/(^|\s)(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\b(Da|De|Do|Das|Dos|E)\b/g, x => x.toLowerCase());

  let rec = [], fer = [], cart = new Map(), cartMes = null, iniciado = false, carregado = false, erroCart = "";
  const graficos = {};
  const sbc = () => window.sb || (typeof sb !== "undefined" ? sb : null);

  async function configurar() {
    const sec = $r("receptivos-section"), nav = $r("receptivos-nav-link");
    if (!sec || !nav || typeof currentUser === "undefined" || !currentUser) return;
    let pode = typeof currentProfile !== "undefined" && currentProfile?.role === "admin";
    if (!pode) pode = await sbc().rpc("portal_tem_termos").then(r => !!r.data, () => false);
    sec.hidden = !pode; nav.hidden = !pode;
    if (!pode) return;
    if (!iniciado) {
      iniciado = true;
      ["rc-projeto", "rc-consultor", "rc-mes", "rc-resultado"].forEach(id => $r(id)?.addEventListener("change", renderizar));
      $r("rc-busca")?.addEventListener("input", () => lista(filtrados()));
      $r("rc-exportar")?.addEventListener("click", exportar);
    }
    if (!carregado) await carregar();
  }

  async function carregar() {
    $r("rc-msg").textContent = "Carregando…";
    try {
      const [a, b] = await Promise.all([
        sbc().from("receptivos").select("id,projeto,consultor,data,texto,empresa,cnpj,cnpj_num,resultado").order("data").range(0, 9999),
        sbc().from("ferias_equipe").select("*").order("inicio").range(0, 1999)
      ]);
      if (a.error) throw a.error; if (b.error) throw b.error;
      rec = (a.data || []).map(r => ({ ...r, consultor: nomeBonito(r.consultor), mes: (r.data || "").slice(0, 7) }));
      fer = (b.data || []).map(prepararFerias);
      const rc = await sbc().rpc("receptivos_carteira").then(r => r, e => ({ error: e }));
      const c = rc.data || []; erroCart = rc.error ? (rc.error.message || String(rc.error)) : "";
      if (erroCart) console.warn("Receptivos x Carteira:", erroCart);
      cart = new Map(c.map(x => [x.receptivo_id, x])); cartMes = c[0]?.ultimo_periodo || null;
      // Login liberado só para alguns consultores/projetos: esconde as férias da equipe.
      const res = await sbc().rpc("termos_minha_restricao").then(r => r.data || {}, () => ({}));
      const restrito = (res.consultores || []).length || (res.projetos || []).length;
      if ($r("rc-ferias-bloco")) $r("rc-ferias-bloco").hidden = !!restrito;
      if (restrito) { fer = []; $r("rc-atualizado") && ($r("rc-atualizado").textContent = `Você vê os receptivos de: ${(res.consultores || []).join(", ") || "todos"} · ${(res.projetos || []).map(p => p === "GE" ? "só Estágio (GE)" : "só Aprendiz (AG)").join(" e ") || "AG e GE"}.`); }
      carregado = true;
      $r("rc-msg").textContent = rec.length || fer.length ? "" : restrito ? "Nenhum receptivo seu chegou ainda. Confira se o seu nome na planilha de Receptivos está igual ao liberado." : "Ainda não chegou nada. Confira se o Apps Script da planilha de Receptivos já rodou (enviarReceptivos).";
      const opc = (id, vals, todos, rot = v => v) => { const s = $r(id), at = s.value; s.replaceChildren(new Option(todos, ""), ...vals.map(v => new Option(rot(v), v))); if ([...s.options].some(o => o.value === at)) s.value = at; };
      opc("rc-consultor", [...new Set(rec.map(r => r.consultor))].sort((x, y) => x.localeCompare(y, "pt-BR")), "Todos");
      opc("rc-mes", [...new Set(rec.map(r => r.mes).filter(Boolean))].sort().reverse(), "Todos os meses", mesRot);
      renderizar();
    } catch (e) {
      $r("rc-msg").textContent = /does not exist|schema cache|Could not find/i.test(e.message || "") ? "Falta rodar o SQL receptivos.sql no Supabase." : "Não foi possível ler: " + (e.message || e);
    }
  }

  // Férias: dias, retorno (próximo dia útil), banco de horas (número de dias ou data de saída antes)
  function prepararFerias(f) {
    const r = { ...f, nome: nomeBonito(f.colaborador) };
    r.diasFerias = f.inicio && f.fim ? dias(f.inicio, f.fim) + 1 : null;
    let ret = f.fim ? somaDias(f.fim, 1) : null;
    while (ret && [0, 6].includes(dt(ret).getDay())) ret = somaDias(ret, 1);
    r.retorno = ret;
    const b = String(f.banco || ""), dBanco = b.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
    r.bancoDias = null; r.saida = f.inicio;
    if (dBanco && f.inicio) {
      const ano = dBanco[3] ? (dBanco[3].length === 2 ? "20" + dBanco[3] : dBanco[3]) : f.inicio.slice(0, 4);
      let s = `${ano}-${dBanco[2].padStart(2, "0")}-${dBanco[1].padStart(2, "0")}`;
      if (s > f.inicio) s = `${Number(ano) - 1}${s.slice(4)}`;
      r.saida = s; r.bancoDias = dias(s, f.inicio);
    } else if (/^\d+([.,]\d+)?$/.test(b.trim())) {
      r.bancoDias = Number(b.replace(",", ".")); r.saida = f.inicio ? somaDias(f.inicio, -Math.round(r.bancoDias)) : null;
    } else {
      const m = String(f.observacao || "").match(/(\d+)\s*dias?\s*(?:de\s*)?banco/i);
      if (m && f.inicio) { r.bancoDias = Number(m[1]); r.saida = somaDias(f.inicio, -r.bancoDias); }
    }
    r.status = !f.fim ? "sem data" : hoje > f.fim ? "voltou" : (r.saida || f.inicio) <= hoje ? "ferias" : "proxima";
    return r;
  }

  function filtrados() {
    const p = $r("rc-projeto").value, c = $r("rc-consultor").value, m = $r("rc-mes").value, s = $r("rc-resultado").value;
    return rec.filter(r => (!p || r.projeto === p) && (!c || r.consultor === c) && (!m || r.mes === m) && (!s || r.resultado === s));
  }

  const kpi = (rot, val, sub, cls = "") => `<article class="tp-kpi ${cls}"><span>${rot}</span><strong>${val}</strong><small>${sub}</small></article>`;
  function novo(id, cfg) { const cv = $r(id); if (!cv || typeof Chart === "undefined") return; graficos[id]?.destroy?.(); graficos[id] = new Chart(cv, cfg); }
  const dica = { backgroundColor: "#102744", padding: 10, cornerRadius: 8, titleFont: { family: fonte, weight: "800" }, bodyFont: { family: fonte } };
  const legenda = { position: "bottom", labels: { usePointStyle: true, pointStyle: "rectRounded", boxWidth: 10, padding: 14, color: TINTA, font: { family: fonte, weight: "700", size: 11.5 } } };
  const eixo = { grid: { display: false }, border: { display: false }, ticks: { color: TINTA, font: { family: fonte, weight: "700", size: 11.5 } } };

  function renderizar() {
    if (!carregado) return;
    feriasPainel();
    const L = filtrados(), n = k => L.filter(r => r.resultado === k).length;
    const ag = L.filter(r => r.projeto === "AG" && r.resultado === "Ganho"), agJ = ag.filter(r => (cart.get(r.id)?.ativos || 0) > 0);
    $r("rc-kpis").innerHTML =
      kpi("Receptivos", int(L.length), `${int(L.filter(r => r.projeto === "AG").length)} Aprendiz · ${int(L.filter(r => r.projeto === "GE").length)} Estágio`) +
      kpi("🟢 Fecharam parceria", int(n("Ganho")), `conversão de ${pctTxt(n("Ganho"), L.length)}`, "destaque") +
      kpi("🟠 Em negociação", int(n("Negociação")), `${pctTxt(n("Negociação"), L.length)} dos receptivos`) +
      kpi("🔴 Perdidos", int(n("Perdido")), `${pctTxt(n("Perdido"), L.length)} dos receptivos${n("Sem cor") ? ` · ${int(n("Sem cor"))} sem cor` : ""}`) +
      kpi("AG fechados com jovem", `${int(agJ.length)} <em>de ${int(ag.length)}</em>`, `${pctTxt(agJ.length, ag.length)} dos receptivos AG ganhos já têm jovem ativo · ${int(agJ.reduce((t, r) => t + (cart.get(r.id)?.ativos || 0), 0))} jovens`);
    porConsultor(L); porMes(); lista(L);
  }

  function porConsultor(L) {
    const cons = [...new Set(L.map(r => r.consultor))].map(c => ({ c, n: L.filter(r => r.consultor === c).length })).sort((a, b) => b.n - a.n);
    const caixa = $r("rc-g-cons-caixa"); if (caixa) caixa.style.height = `${Math.max(220, cons.length * 38 + 60)}px`;
    novo("rc-g-cons", { type: "bar", data: { labels: cons.map(x => x.c), datasets: Object.keys(RES).map(k => ({ label: k, data: cons.map(x => L.filter(r => r.consultor === x.c && r.resultado === k).length), backgroundColor: RES[k], borderRadius: 4, borderSkipped: false, barThickness: 22 })) },
      plugins: [{ id: "rcFim", afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textBaseline = "middle"; ctx.font = `800 11.5px ${fonte}`; ctx.fillStyle = TINTA;
        cons.forEach((x, i) => { let xm = 0, y = 0; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { xm = Math.max(xm, el.x); y = el.y; } });
          ctx.fillText(`${int(x.n)}  ·  ${pctTxt(L.filter(r => r.consultor === x.c && r.resultado === "Ganho").length, x.n)} conv.`, xm + 8, y); }); ctx.restore(); } }],
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, layout: { padding: { right: 104 } }, scales: { x: { stacked: true, display: false }, y: { ...eixo, stacked: true } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 3, color: "#fff", font: { family: fonte, weight: "800", size: 10.5 } }, tooltip: { ...dica, mode: "index" } } } });
  }

  function porMes() {
    const p = $r("rc-projeto").value, c = $r("rc-consultor").value, s = $r("rc-resultado").value, sel = $r("rc-mes").value;
    const L = rec.filter(r => (!p || r.projeto === p) && (!c || r.consultor === c) && (!s || r.resultado === s));
    const meses = [...new Set(L.map(r => r.mes).filter(Boolean))].sort();
    const tot = meses.map(m => L.filter(r => r.mes === m).length), gan = meses.map(m => L.filter(r => r.mes === m && r.resultado === "Ganho").length);
    novo("rc-g-mes", { type: "bar", data: { labels: meses.map(mesRot), datasets: Object.keys(RES).map(k => ({ label: k, data: meses.map(m => L.filter(r => r.mes === m && r.resultado === k).length), backgroundColor: meses.map(m => !sel || sel === m ? RES[k] : RES[k] + "55"), borderRadius: 4, borderSkipped: false, maxBarThickness: 44 })) },
      plugins: [{ id: "rcTopo", afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textAlign = "center";
        meses.forEach((m, i) => { let y = Infinity, x = null; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { y = Math.min(y, el.y); x = el.x; } }); if (x == null) return;
          ctx.fillStyle = TINTA; ctx.font = `900 12.5px ${fonte}`; ctx.fillText(int(tot[i]), x, y - 20); ctx.fillStyle = "#16835b"; ctx.font = `800 10.5px ${fonte}`; ctx.fillText(pctTxt(gan[i], tot[i]), x, y - 7); }); ctx.restore(); } }],
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 34 } }, scales: { x: { ...eixo, stacked: true, ticks: { ...eixo.ticks, color: "#5b6b80" } }, y: { stacked: true, display: false, grace: "12%" } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 4, color: "#fff", font: { family: fonte, weight: "800", size: 10.5 } }, tooltip: { ...dica, mode: "index", callbacks: { footer: it => `Conversão: ${pctTxt(gan[it[0].dataIndex], tot[it[0].dataIndex])}` } } } } });
  }

  function tabela(cabs, linhas, vazio = "Nada para mostrar com estes filtros.") {
    if (!linhas.length) return `<p class="tp-vazio">${vazio}</p>`;
    return `<table><thead><tr>${cabs.map(c => `<th class="${c.n ? "n" : ""}">${c.t}</th>`).join("")}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map((v, i) => `<td class="${cabs[i].n ? "n" : ""}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }
  const chip = r => `<span class="tp-tag ${({ "Ganho": "verde", "Negociação": "laranja", "Perdido": "vermelho" })[r] || "cinza"}">${esc(r)}</span>`;

  function lista(L) {
    $r("rc-lista-nota").textContent = erroCart ? `⚠ Não consegui cruzar com a Carteira: ${erroCart}` : `Aprendiz: procurado na Carteira${cartMes ? ` de ${mesRot(String(cartMes).slice(0, 7))}` : ""} pelo CNPJ (quando está escrito) ou pelo nome da empresa. Estágio: só o resultado.`;
    const q = norm($r("rc-busca")?.value || "");
    const rows = L.filter(r => !q || norm(`${r.empresa} ${r.consultor} ${r.texto}`).includes(q)).sort((a, b) => (b.data || "").localeCompare(a.data || ""));
    $r("rc-lista").innerHTML = tabela([{ t: "Data" }, { t: "Consultor" }, { t: "Projeto" }, { t: "Empresa" }, { t: "CNPJ" }, { t: "Resultado" }, { t: "Jovens na Carteira", n: 1 }],
      rows.slice(0, 400).map(r => { const c = cart.get(r.id);
        const cj = r.projeto !== "AG" ? `<span class="tp-vazio">—</span>` : c?.via ? `<span class="tp-tag ${c.ativos ? "verde" : "cinza"}" title="Achado pelo ${c.via === "cnpj" ? "CNPJ" : "nome"}: ${esc(c.empresa_carteira)}">${c.ativos ? int(c.ativos) + " jovens" : "sem jovem ativo"}</span>` : `<span class="tp-vazio" title="Não achei essa empresa na Carteira">não está na carteira</span>`;
        return [dataBR(r.data), esc(r.consultor), r.projeto, esc(r.empresa || r.texto), esc(r.cnpj || ""), chip(r.resultado), cj]; }),
      q ? "Nenhum receptivo com essa busca." : undefined) + (rows.length > 400 ? `<p class="tp-vazio">Mostrando os 400 mais recentes de ${int(rows.length)}.</p>` : "");
  }

  function feriasPainel() {
    const F = fer.filter(f => f.inicio && f.fim);
    const agora = F.filter(f => f.status === "ferias"), prox = F.filter(f => f.status === "proxima").sort((a, b) => (a.saida || a.inicio).localeCompare(b.saida || b.inicio));
    $r("rc-ferias-kpis").innerHTML =
      kpi("De férias agora", int(agora.length), agora.length ? agora.map(f => `${f.nome.split(" ")[0]} volta ${dataBR(f.retorno)}`).join(" · ") : "ninguém de férias hoje", agora.length ? "alerta" : "") +
      kpi("Próximas férias", prox.length ? prox[0].nome.split(" ")[0] : "—", prox.length ? `sai ${dataBR(prox[0].saida || prox[0].inicio)} (em ${int(dias(hoje, prox[0].saida || prox[0].inicio))} dias) · ${int(prox.length)} programada(s)` : "nenhuma programada") +
      kpi("Pessoas com férias marcadas", int(new Set(F.map(f => f.colaborador)).size), `${int(F.length)} período(s) na planilha`);
    // linha do tempo: do 1º dia do mês passado até 4 meses à frente (ou até o fim da última férias)
    const ini0 = (() => { const d = new Date(); d.setMonth(d.getMonth() - 1, 1); return iso(d); })();
    let fim0 = (() => { const d = new Date(); d.setMonth(d.getMonth() + 4, 0); return iso(d); })();
    F.forEach(f => { if (f.fim > fim0 && f.fim < somaDias(ini0, 400)) fim0 = f.fim; });
    const total = dias(ini0, fim0) + 1, pos = s => Math.max(0, Math.min(100, dias(ini0, s) / total * 100));
    const meses = []; for (let d = dt(ini0); iso(d) <= fim0; d.setMonth(d.getMonth() + 1, 1)) meses.push(iso(d));
    const vis = F.filter(f => f.fim >= ini0 && (f.saida || f.inicio) <= fim0);
    const pessoas = [...new Set(vis.map(f => f.nome))];
    $r("rc-gantt").innerHTML = !vis.length ? `<p class="tp-vazio">Nenhuma férias entre ${mesRot(ini0.slice(0, 7))} e ${mesRot(fim0.slice(0, 7))}.</p>` :
      `<div class="rc-g-cab"><span></span><div class="rc-g-trilho">${meses.map(m => `<i style="left:${pos(m)}%">${mesRot(m.slice(0, 7))}</i>`).join("")}</div></div>` +
      pessoas.map(p => `<div class="rc-g-linha"><span>${esc(p)}</span><div class="rc-g-trilho">${meses.map(m => `<b style="left:${pos(m)}%"></b>`).join("")}<em class="rc-hoje" style="left:${pos(hoje)}%"></em>
        ${vis.filter(f => f.nome === p).map(f => `${f.bancoDias && f.saida < f.inicio ? `<s class="rc-banco" style="left:${pos(f.saida)}%;width:${pos(f.inicio) - pos(f.saida)}%" title="Banco de horas: ${int(f.bancoDias)} dia(s)"></s>` : ""}<a class="rc-barra ${f.status}" style="left:${pos(f.inicio)}%;width:${Math.max(1, pos(somaDias(f.fim, 1)) - pos(f.inicio))}%" title="${esc(`${p}: ${dataBR(f.saida)} a ${dataBR(f.fim)} · volta ${dataBR(f.retorno)}${f.observacao ? " · " + f.observacao : ""}`)}">${int(f.diasFerias)}d</a>`).join("")}</div></div>`).join("");
    const st = f => f.status === "ferias" ? `<span class="tp-tag laranja">de férias · volta em ${int(dias(hoje, f.retorno))} dia(s)</span>` : f.status === "proxima" ? `<span class="tp-tag verde">sai em ${int(dias(hoje, f.saida || f.inicio))} dia(s)</span>` : `<span class="tp-tag cinza">já voltou</span>`;
    const ordem = { ferias: 0, proxima: 1, voltou: 2 };
    $r("rc-ferias-tabela").innerHTML = tabela([{ t: "Colaborador" }, { t: "Sai" }, { t: "Férias" }, { t: "Volta" }, { t: "Dias de férias", n: 1 }, { t: "Banco de horas", n: 1 }, { t: "Situação" }, { t: "Observação" }],
      [...F].sort((a, b) => ordem[a.status] - ordem[b.status] || (a.inicio || "").localeCompare(b.inicio || "")).map(f => [
        `<strong>${esc(f.nome)}</strong>${f.periodo > 1 ? ` <small class="tp-vazio">${f.periodo}º período</small>` : ""}`,
        `${dataBR(f.saida || f.inicio)} <small class="tp-vazio">${diaSem(f.saida || f.inicio)}</small>`,
        `${dataBR(f.inicio)} a ${dataBR(f.fim)}`, `${dataBR(f.retorno)} <small class="tp-vazio">${diaSem(f.retorno)}</small>`,
        int(f.diasFerias), f.bancoDias ? `${int(f.bancoDias)} dia(s)` : "—", st(f),
        esc(f.observacao || "") + (f.datas_ajustadas ? ` <span class="tp-tag laranja" title="Na planilha o fim estava antes do início: considerei o fim no ano seguinte">conferir o ano na planilha</span>` : "")]),
      "Nenhuma férias com data na planilha.");
  }

  function exportar() {
    if (!carregado || typeof window.baixarExcel !== "function") return;
    window.baixarExcel("receptivos-e-ferias.xlsx", [
      { nome: "Receptivos", titulo: "Receptivos", colunas: [{ titulo: "Data" }, { titulo: "Consultor" }, { titulo: "Projeto" }, { titulo: "Empresa" }, { titulo: "CNPJ" }, { titulo: "Resultado" }, { titulo: "Jovens ativos (AG)", tipo: "inteiro" }, { titulo: "Texto na planilha" }],
        linhas: filtrados().map(r => [dataBR(r.data), r.consultor, r.projeto, r.empresa, r.cnpj, r.resultado, r.projeto === "AG" ? (cart.get(r.id)?.ativos || 0) : "", r.texto]) },
      { nome: "Férias", titulo: "Férias da equipe", colunas: [{ titulo: "Colaborador" }, { titulo: "Sai" }, { titulo: "Início" }, { titulo: "Fim" }, { titulo: "Volta" }, { titulo: "Dias de férias", tipo: "inteiro" }, { titulo: "Banco (dias)", tipo: "inteiro" }, { titulo: "Observação" }],
        linhas: fer.map(f => [f.nome, dataBR(f.saida), dataBR(f.inicio), dataBR(f.fim), dataBR(f.retorno), f.diasFerias ?? "", f.bancoDias ?? "", f.observacao || ""]) }
    ]);
  }

  window.configurarReceptivos = () => configurar().catch(e => console.error("Receptivos:", e));
})();

/* =====================================================================
   CENTRAL DE ESTÁGIO — planilha CENTRAL ESTÁGIO RECRUTAMENTO (Apps Script)
   Duas abas: Contratos e faturamento · Vagas e recrutamento.
   Fechamento: do dia 25 do mês anterior ao dia 24 (25/08 a 24/09 = setembro).
   Matrícula: cobrada uma única vez, no fechamento em que o contrato começou.
===================================================================== */
(() => {
  const $c = id => document.getElementById(id);
  const norm = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const int = v => Math.round(Number(v) || 0).toLocaleString("pt-BR");
  const brl = v => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const brlC = v => Math.abs(v) >= 1000 ? `R$ ${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : brl(v);
  const pctTxt = (a, b) => b > 0 ? `${(a / b * 100).toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%` : "—";
  const CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const LONGO = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const dt = s => new Date(s + "T12:00:00");
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const dataBR = s => s ? dt(s).toLocaleDateString("pt-BR") : "—";
  const dias = (a, b) => Math.round((dt(b) - dt(a)) / 864e5);
  const hoje = iso(new Date());
  const fonte = "Manrope, 'Segoe UI', Arial, sans-serif", TINTA = "#17365d";
  const ciclo = s => { if (!s) return ""; const d = dt(s); if (d.getDate() >= 25) d.setMonth(d.getMonth() + 1, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const cicloIni = c => iso(new Date(Number(c.slice(0, 4)), Number(c.slice(5, 7)) - 2, 25, 12));
  const cicloFim = c => `${c}-24`;
  const cicloAnt = c => { const d = new Date(Number(c.slice(0, 4)), Number(c.slice(5, 7)) - 2, 15, 12); return iso(d).slice(0, 7); };
  const cicloRot = c => c ? `${CURTO[Number(c.slice(5, 7)) - 1]}/${c.slice(2, 4)}` : "—";
  const cicloLongo = c => c ? `${LONGO[Number(c.slice(5, 7)) - 1]}/${c.slice(0, 4)} (${dataBR(cicloIni(c))} a ${dataBR(cicloFim(c))})` : "";
  const nomeEmp = s => String(s || "").replace(/\s*\(?\s*\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\s*\)?/g, "").replace(/\s*CNPJ\s*:?\s*$/i, "").trim() || "Sem empresa";
  const nomeP = s => String(s || "").toLowerCase().replace(/(^|\s)(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).trim();
  const grupoVaga = s => { const n = norm(s); if (n.startsWith("fechad")) return "Fechada"; if (n.startsWith("cancel")) return "Cancelada"; if (n.replace(/\s/g, "").startsWith("standby")) return "Stand by"; return "Em aberto"; };
  const COR = { "Fechada": "#1f9d6b", "Em aberto": "#3d7fd1", "Stand by": "#e29a2d", "Cancelada": "#d6574f" };
  // motivo de cancelamento: agrupa a observação em poucas categorias
  const motivoDe = o => { const n = norm(o);
    if (!n) return "Sem observação"; if (/clt|efetiv/.test(n)) return "Contratou CLT / efetivou"; if (/retorno|nao respond|sem resposta|parou de responder/.test(n)) return "Empresa sem retorno";
    if (/desist/.test(n)) return "Candidato(a) desistiu"; if (/outra (empresa|agencia|instituicao)|ciee|concorr|nube|iel/.test(n)) return "Fechou com outra agência";
    if (/valor|custo|caro|preco|taxa/.test(n)) return "Valor / custo"; if (/cancel|nao vai|nao tem mais|suspens|congel/.test(n)) return "Empresa cancelou a vaga"; return "Outros"; };

  let vagas = [], contratos = [], standby = [], iniciado = false, carregado = false, vencDias = 30, aba = "contratos";
  const graficos = {};
  const sbc = () => window.sb || (typeof sb !== "undefined" ? sb : null);
  async function lerTodas(t) { const out = []; for (let i = 0; i < 20000; i += 1000) { const { data, error } = await sbc().from(t).select("*").range(i, i + 999); if (error) throw error; out.push(...(data || [])); if (!data || data.length < 1000) break; } return out; }

  async function configurar() {
    const sec = $c("central-section"), nav = $c("central-nav-link");
    if (!sec || !nav || typeof currentUser === "undefined" || !currentUser) return;
    let pode = typeof currentProfile !== "undefined" && currentProfile?.role === "admin";
    if (!pode) pode = await sbc().rpc("portal_tem_central").then(r => !!r.data, () => false);
    sec.hidden = !pode; nav.hidden = !pode;
    if (!pode) return;
    if (!iniciado) {
      iniciado = true;
      ["ce-ciclo", "ce-cidade", "ce-tipo", "ce-recrutadora", "ce-responsavel"].forEach(id => $c(id)?.addEventListener("change", renderizar));
      $c("ce-exportar")?.addEventListener("click", exportar);
      $c("ce-abas")?.addEventListener("click", e => { const b = e.target.closest("button[data-aba]"); if (!b) return; aba = b.dataset.aba; [...$c("ce-abas").children].forEach(x => x.classList.toggle("ativo", x === b)); renderizar(); });
      $c("ce-venc-filtro")?.addEventListener("click", e => { const b = e.target.closest("button[data-d]"); if (!b) return; vencDias = Number(b.dataset.d); [...$c("ce-venc-filtro").children].forEach(x => x.classList.toggle("ativo", x === b)); vencimentos(); });
    }
    if (!carregado) await carregar();
  }

  async function carregar() {
    $c("ce-msg").textContent = "Carregando a Central de Estágio…";
    try {
      const [v, c, s] = await Promise.all([lerTodas("ce_vagas"), lerTodas("ce_contratos"), lerTodas("ce_standby")]);
      vagas = v.map(r => ({ ...r, grupo: grupoVaga(r.status), ciclo: ciclo(r.abertura), emp: nomeEmp(r.empresa), recrutadora: nomeP(r.recrutadora) || "Sem recrutadora", cursoN: String(r.curso || "Sem curso").trim(), cidadeN: String(r.cidade || "Sem cidade").trim() }));
      contratos = c.map(r => ({ ...r, emp: nomeEmp(r.empresa), cicloIni: ciclo(r.data_inicio), cicloFimC: ciclo(r.data_encerramento), fimEfetivo: r.data_encerramento || r.data_termino || null,
        finalizado: norm(r.status).startsWith("processo finalizado"), resp: nomeP(r.responsavel) || "Sem responsável", iesN: String(r.ies || "Sem instituição").trim() }));
      standby = s;
      const cfg = await sbc().from("ce_config").select("ultima_sync").maybeSingle().then(r => r.data, () => null);
      if (cfg?.ultima_sync) $c("ce-atualizado").textContent = `Planilha CENTRAL ESTÁGIO RECRUTAMENTO · atualizada em ${new Date(cfg.ultima_sync).toLocaleString("pt-BR")} · fechamento do dia 25 ao dia 24.`;
      carregado = true;
      $c("ce-msg").textContent = vagas.length || contratos.length ? "" : "Ainda não chegou nada. Confira se o Apps Script da planilha da Central já rodou (enviarCentral).";
      const ciclos = [...new Set([...vagas.map(r => r.ciclo), ...contratos.map(r => r.cicloIni)].filter(Boolean))].filter(c => c <= ciclo(hoje)).sort().reverse();
      const opc = (id, vals, todos, rot = x => x) => { const s = $c(id), at = s.value; s.replaceChildren(new Option(todos, ""), ...vals.map(x => new Option(rot(x), x))); if ([...s.options].some(o => o.value === at)) s.value = at; };
      opc("ce-ciclo", ciclos, "Todos os fechamentos", cicloLongo);
      if (!$c("ce-ciclo").value && ciclos.includes(ciclo(hoje))) $c("ce-ciclo").value = ciclo(hoje);
      opc("ce-cidade", [...new Set([...vagas, ...contratos].map(r => r.cidade).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR")), "Todas as cidades");
      opc("ce-recrutadora", [...new Set(vagas.map(r => r.recrutadora))].sort((a, b) => a.localeCompare(b, "pt-BR")), "Todas");
      opc("ce-responsavel", [...new Set(contratos.map(r => r.resp))].sort((a, b) => a.localeCompare(b, "pt-BR")), "Todos");
      renderizar();
    } catch (e) {
      $c("ce-msg").textContent = /does not exist|schema cache|Could not find/i.test(e.message || "") ? "Falta rodar o SQL central-estagio.sql no Supabase." : "Não foi possível ler a Central: " + (e.message || e);
    }
  }

  const fCid = () => $c("ce-cidade").value, fTipo = () => $c("ce-tipo").value, fRec = () => $c("ce-recrutadora").value, fResp = () => $c("ce-responsavel").value, fCic = () => $c("ce-ciclo").value;
  const cicloRef = () => fCic() || ciclo(hoje);
  const vagasF = (semCiclo = false) => vagas.filter(r => (!fCid() || r.cidade === fCid()) && (!fTipo() || norm(r.tipo) === norm(fTipo())) && (!fRec() || r.recrutadora === fRec()) && (semCiclo || !fCic() || r.ciclo === fCic()));
  const contF = () => contratos.filter(r => (!fCid() || r.cidade === fCid()) && (!fTipo() || norm(r.tipo) === norm(fTipo())) && (!fResp() || r.resp === fResp()));
  const ativoNoCiclo = (r, c) => r.finalizado && r.data_inicio && r.data_inicio <= cicloFim(c) && (!r.fimEfetivo || r.fimEfetivo >= cicloIni(c));
  const ativoHoje = r => r.finalizado && r.data_inicio && r.data_inicio <= hoje && (!r.fimEfetivo || r.fimEfetivo >= hoje);
  function valoresDo(c, lista) {
    const ativos = lista.filter(r => ativoNoCiclo(r, c)), novos = lista.filter(r => r.finalizado && r.cicloIni === c), enc = lista.filter(r => r.finalizado && r.cicloFimC === c);
    const mens = ativos.reduce((t, r) => t + (Number(r.taxa_mensal) || 0), 0), matr = novos.reduce((t, r) => t + (Number(r.matricula) || 0), 0);
    return { lista: ativos, ativos: ativos.length, novos: novos.length, enc: enc.length, mens, matr, total: mens + matr, matrQtd: novos.filter(r => Number(r.matricula) > 0).length };
  }

  const kpi = (rot, val, sub, cls = "") => `<article class="tp-kpi ${cls}"><span>${rot}</span><strong>${val}</strong><small>${sub}</small></article>`;
  function novo(id, cfg) { const cv = $c(id); if (!cv || typeof Chart === "undefined") return; graficos[id]?.destroy?.(); graficos[id] = new Chart(cv, cfg); }
  const dica = { backgroundColor: "#102744", padding: 10, cornerRadius: 8, titleFont: { family: fonte, weight: "800" }, bodyFont: { family: fonte } };
  const legenda = { position: "bottom", labels: { usePointStyle: true, pointStyle: "rectRounded", boxWidth: 10, padding: 14, color: TINTA, font: { family: fonte, weight: "700", size: 11.5 } } };
  const eixo = { grid: { display: false }, border: { display: false }, ticks: { color: TINTA, font: { family: fonte, weight: "700", size: 11.5 } } };
  const eixoX = { ...eixo, ticks: { ...eixo.ticks, color: "#5b6b80" } };
  const media = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const diasTxt = v => v == null ? "—" : `${Math.round(v).toLocaleString("pt-BR")} dia${Math.round(v) === 1 ? "" : "s"}`;
  const varTxt = (a, b) => b ? `${a >= b ? "▲" : "▼"} ${pctTxt(Math.abs(a - b), b)} vs. fechamento anterior` : "sem fechamento anterior";
  const corta = (t, n = 32) => String(t).length > n ? String(t).slice(0, n - 1) + "…" : String(t);
  function tabela(cabs, linhas, vazio = "Nada para mostrar com estes filtros.") {
    if (!linhas.length) return `<p class="tp-vazio">${vazio}</p>`;
    return `<table><thead><tr>${cabs.map(c => `<th class="${c.n ? "n" : ""}">${c.t}</th>`).join("")}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map((v, i) => `<td class="${cabs[i].n ? "n" : ""}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }
  // barras deitadas simples (valor + texto ao lado)
  function barrasH(id, caixaId, itens, cor, rotulo) {
    const caixa = $c(caixaId); if (caixa) caixa.style.height = `${Math.max(180, itens.length * 30 + 40)}px`;
    novo(id, { type: "bar", data: { labels: itens.map(x => corta(x.k)), datasets: [{ data: itens.map(x => x.v), backgroundColor: itens.map((_, i) => i === 0 ? TINTA : cor), borderRadius: 5, borderSkipped: false, barThickness: 18 }] },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, layout: { padding: { right: 110 } }, scales: { x: { display: false, grace: "8%" }, y: { ...eixo, ticks: { ...eixo.ticks, font: { family: fonte, weight: "700", size: 10.5 } } } },
        plugins: { legend: { display: false }, datalabels: { anchor: "end", align: "end", clamp: false, color: TINTA, font: { family: fonte, weight: "800", size: 11 }, formatter: (v, c) => rotulo(itens[c.dataIndex]) },
          tooltip: { ...dica, callbacks: { title: it => itens[it[0].dataIndex].k, label: c => " " + rotulo(itens[c.dataIndex]) } } } } });
  }
  const ciclosDoGrafico = () => [...new Set([...vagasF(true).map(r => r.ciclo), ...contF().filter(r => r.finalizado).map(r => r.cicloIni)].filter(Boolean))].filter(c => c <= ciclo(hoje)).sort();

  function renderizar() {
    if (!carregado) return;
    $c("ce-aba-contratos").hidden = aba !== "contratos"; $c("ce-aba-vagas").hidden = aba !== "vagas";
    document.querySelectorAll(".ce-so-vagas").forEach(e => e.hidden = aba !== "vagas");
    document.querySelectorAll(".ce-so-contratos").forEach(e => e.hidden = aba !== "contratos");
    alertas();
    if (aba === "contratos") renderContratos(); else renderVagas();
  }

  /* ---------------- CONTRATOS E FATURAMENTO ---------------- */
  function renderContratos() {
    const C = contF(), c = cicloRef(), val = valoresDo(c, C), ant = valoresDo(cicloAnt(c), C);
    const at = C.filter(ativoHoje), mensHoje = at.reduce((t, r) => t + (Number(r.taxa_mensal) || 0), 0);
    const bolsa = media(at.map(r => Number(r.valor_bolsa)).filter(x => x > 0)), tk = at.length ? mensHoje / at.length : 0;
    const enc = C.filter(r => r.finalizado && r.data_encerramento), antes = enc.filter(r => r.data_termino && r.data_encerramento < r.data_termino && dias(r.data_encerramento, r.data_termino) > 7);
    const dur = media(enc.filter(r => r.data_inicio).map(r => dias(r.data_inicio, r.data_encerramento)).filter(x => x >= 0));
    $c("ce-kpis-c").innerHTML =
      kpi(`Faturamento · ${cicloRot(c)}`, brlC(val.total), `${brl(val.mens)} mensalidades + ${brl(val.matr)} matrículas · ${varTxt(val.total, ant.total)}`, "destaque") +
      kpi("Contratos ativos hoje", int(at.length), `${brl(mensHoje)} por mês · ticket ${brl(tk)}`) +
      kpi(`Novos · ${cicloRot(c)}`, int(val.novos), `${int(val.matrQtd)} com matrícula · ${varTxt(val.novos, ant.novos)}`) +
      kpi(`Encerrados · ${cicloRot(c)}`, int(val.enc), `saldo do fechamento: ${val.novos - val.enc >= 0 ? "+" : ""}${int(val.novos - val.enc)}`) +
      kpi("Bolsa média", bolsa ? brl(bolsa) : "—", "dos contratos ativos (valor pago ao estagiário)") +
      kpi("Rescisão antecipada", `${int(antes.length)} <em>de ${int(enc.length)}</em>`, `${pctTxt(antes.length, enc.length)} dos encerrados saíram antes do término · duração média ${diasTxt(dur)}`, antes.length / Math.max(1, enc.length) > .3 ? "alerta" : "");
    graficoValores(C); graficoMovimento(C);
    const porEmp = [...new Set(val.lista.map(r => r.emp))].map(k => { const R = val.lista.filter(r => r.emp === k); return { k, v: R.reduce((t, r) => t + (Number(r.taxa_mensal) || 0), 0), n: R.length }; }).sort((a, b) => b.v - a.v).slice(0, 12);
    barrasH("ce-g-fat", "ce-g-fat-caixa", porEmp, "#245b91", x => `${brl(x.v)} · ${int(x.n)} contr.`);
    const porIes = [...new Set(at.map(r => r.iesN))].map(k => ({ k, v: at.filter(r => r.iesN === k).length })).sort((a, b) => b.v - a.v).slice(0, 12);
    barrasH("ce-g-ies", "ce-g-ies-caixa", porIes, "#2bb3a3", x => `${int(x.v)} · ${pctTxt(x.v, at.length)}`);
    responsaveis(C, c); perfil(at); pipeline(C); encerramentos(C); vencimentos();
  }
  function graficoValores(C) {
    const cs = ciclosDoGrafico(), sel = fCic(), vals = cs.map(c => valoresDo(c, C));
    novo("ce-g-valor", { type: "bar", data: { labels: cs.map(cicloRot), datasets: [
        { label: "Mensalidades", data: vals.map(v => Math.round(v.mens)), backgroundColor: cs.map(c => sel && c !== sel ? "#245b9155" : "#245b91"), borderRadius: 4, borderSkipped: false, maxBarThickness: 56 },
        { label: "Matrículas (1 vez)", data: vals.map(v => Math.round(v.matr)), backgroundColor: cs.map(c => sel && c !== sel ? "#e29a2d55" : "#e29a2d"), borderRadius: 4, borderSkipped: false, maxBarThickness: 56 }] },
      plugins: [{ id: "ceTotal", afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textAlign = "center";
        cs.forEach((c, i) => { let y = Infinity, x = null; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { y = Math.min(y, el.y); x = el.x; } }); if (x == null) return;
          const a = vals[i - 1]?.total; ctx.fillStyle = TINTA; ctx.font = `900 12px ${fonte}`; ctx.fillText(brlC(vals[i].total), x, y - 20);
          if (a) { ctx.fillStyle = vals[i].total >= a ? "#16835b" : "#b42318"; ctx.font = `800 10px ${fonte}`; ctx.fillText(`${vals[i].total >= a ? "▲" : "▼"} ${pctTxt(Math.abs(vals[i].total - a), a)}`, x, y - 7); } }); ctx.restore(); } }],
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 34 } }, scales: { x: { ...eixoX, stacked: true }, y: { stacked: true, display: false, grace: "14%" } },
        plugins: { legend: legenda, datalabels: { display: false }, tooltip: { ...dica, mode: "index", callbacks: { title: it => cicloLongo(cs[it[0].dataIndex]), label: x => ` ${x.dataset.label}: ${brl(x.raw)}`, footer: it => { const v = vals[it[0].dataIndex]; return `Total: ${brl(v.total)} · ${int(v.ativos)} ativos · ${int(v.novos)} novos`; } } } } } });
  }
  function graficoMovimento(C) {
    const cs = ciclosDoGrafico(), vals = cs.map(c => valoresDo(c, C));
    novo("ce-g-mov", { type: "bar", data: { labels: cs.map(cicloRot), datasets: [
        { type: "line", label: "Ativos no fechamento", data: vals.map(v => v.ativos), borderColor: TINTA, backgroundColor: TINTA, borderWidth: 3, tension: .35, pointRadius: 4, pointBackgroundColor: "#fff", yAxisID: "y2", order: 0,
          datalabels: { align: "top", anchor: "end", color: TINTA, font: { family: fonte, weight: "900", size: 11.5 } } },
        { label: "Começaram", data: vals.map(v => v.novos), backgroundColor: "#1f9d6b", borderRadius: 5, borderSkipped: false, maxBarThickness: 34, order: 1 },
        { label: "Encerraram", data: vals.map(v => v.enc), backgroundColor: "#d6574f", borderRadius: 5, borderSkipped: false, maxBarThickness: 34, order: 1 }] },
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 22 } }, scales: { x: eixoX, y: { display: false, beginAtZero: true, grace: "30%" }, y2: { display: false, beginAtZero: true, grace: "12%" } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] > 0, anchor: "end", align: "end", offset: 1, color: c => c.dataset.backgroundColor, font: { family: fonte, weight: "800", size: 10.5 } },
          tooltip: { ...dica, mode: "index", callbacks: { title: it => cicloLongo(cs[it[0].dataIndex]), footer: it => { const v = vals[it[0].dataIndex]; return `Saldo: ${v.novos - v.enc >= 0 ? "+" : ""}${v.novos - v.enc}`; } } } } } });
  }
  function responsaveis(C, c) {
    const rs = [...new Set(C.map(r => r.resp))].map(n => { const R = C.filter(r => r.resp === n), A = R.filter(ativoHoje);
      return { n, a: A.length, m: A.reduce((t, r) => t + (Number(r.taxa_mensal) || 0), 0), nv: R.filter(r => r.finalizado && r.cicloIni === c).length, v30: R.filter(r => r.finalizado && r.data_termino && !r.data_encerramento && dias(hoje, r.data_termino) >= 0 && dias(hoje, r.data_termino) <= 30).length }; })
      .filter(x => x.a || x.nv).sort((a, b) => b.m - a.m);
    const max = Math.max(1, ...rs.map(x => x.m));
    $c("ce-resp").innerHTML = tabela([{ t: "Responsável" }, { t: "Ativos", n: 1 }, { t: "Mensalidade", n: 1 }, { t: "" }, { t: `Novos ${cicloRot(c)}`, n: 1 }, { t: "Vencem em 30d", n: 1 }],
      rs.map(x => [`<strong>${esc(x.n)}</strong>`, int(x.a), brl(x.m), `<div class="tp-barra"><i style="width:${x.m / max * 100}%"></i></div>`, int(x.nv), x.v30 ? `<span class="tp-tag laranja">${int(x.v30)}</span>` : "0"]));
  }
  function perfil(at) {
    const barra = (titulo, pares) => { const tot = pares.reduce((t, p) => t + p[1], 0) || 1;
      return `<div class="ce-perf"><span>${titulo}</span><div class="ce-perf-barra">${pares.filter(p => p[1]).map(([k, v, cor]) => `<i style="width:${v / tot * 100}%;background:${cor}" title="${esc(k)}: ${int(v)}">${v / tot >= .12 ? `${esc(k)} ${pctTxt(v, tot)}` : ""}</i>`).join("")}</div>
        <small>${pares.map(([k, v]) => `${esc(k)}: ${int(v)}`).join(" · ")}</small></div>`; };
    const c = (f) => at.filter(f).length;
    $c("ce-perfil").innerHTML =
      barra("Programa", [["START", c(r => norm(r.tipo) === "start"), "#245b91"], ["CONNECT", c(r => norm(r.tipo) === "connect"), "#9b6bd6"], ["Sem tipo", c(r => !r.tipo), "#c3cbd6"]]) +
      barra("Repasse da bolsa", [["Empresa", c(r => norm(r.repasse) === "empresa"), "#2bb3a3"], ["GERAR", c(r => norm(r.repasse) === "gerar"), "#e29a2d"], ["Sem info", c(r => !r.repasse), "#c3cbd6"]]) +
      barra("Origem do contrato", [["Processo", c(r => norm(r.p_ou_i).startsWith("process")), "#1f9d6b"], ["Indicação", c(r => norm(r.p_ou_i).startsWith("indica")), "#5b8fd6"], ["Sem info", c(r => !r.p_ou_i), "#c3cbd6"]]) +
      barra("Matrícula cobrada", [["Com matrícula", c(r => Number(r.matricula) > 0), "#e29a2d"], ["Sem matrícula", c(r => !(Number(r.matricula) > 0)), "#c3cbd6"]]);
  }
  function pipeline(C) {
    const P = C.filter(r => !r.finalizado && !/cancel/i.test(r.status || ""));
    const st = [...new Set(P.map(r => r.status || "Sem status"))].map(k => ({ k, R: P.filter(r => (r.status || "Sem status") === k) })).sort((a, b) => b.R.length - a.R.length);
    const canc = C.filter(r => /cancel/i.test(r.status || "")).length;
    $c("ce-pipeline").innerHTML = tabela([{ t: "Status" }, { t: "Contratos", n: 1 }, { t: "Mais antigo" }, { t: "Empresas" }],
      st.map(x => { const v = x.R.map(r => r.data_solicitado).filter(Boolean).sort()[0]; return [`<strong>${esc(x.k)}</strong>`, int(x.R.length), v ? `${dataBR(v)} <small class="tp-vazio">(${int(dias(v, hoje))} dias)</small>` : "—", esc(x.R.slice(0, 3).map(r => corta(r.emp, 26)).join(", ") + (x.R.length > 3 ? "…" : ""))]; }), "Nenhum processo em andamento.") +
      `<p class="tp-nota" style="margin-top:8px">${int(canc)} processo(s) cancelado(s) no total.</p>`;
  }
  function encerramentos(C) {
    const E = C.filter(r => r.finalizado && r.data_encerramento).sort((a, b) => b.data_encerramento.localeCompare(a.data_encerramento));
    $c("ce-encerr").innerHTML = tabela([{ t: "Estagiário(a)" }, { t: "Empresa" }, { t: "Encerrou" }, { t: "Previsto" }, { t: "Tipo" }],
      E.slice(0, 25).map(r => { const antes = r.data_termino && r.data_encerramento < r.data_termino && dias(r.data_encerramento, r.data_termino) > 7;
        return [esc(nomeP(r.nome)), esc(corta(r.emp, 28)), dataBR(r.data_encerramento), dataBR(r.data_termino), antes ? `<span class="tp-tag vermelho">antes · ${int(dias(r.data_encerramento, r.data_termino))} dias</span>` : `<span class="tp-tag verde">no prazo</span>`]; }),
      "Nenhum contrato encerrado.") + (E.length > 25 ? `<p class="tp-vazio">Mostrando os 25 mais recentes de ${int(E.length)} (todos no Excel).</p>` : "");
  }
  const listaVencendo = () => contF().filter(r => r.finalizado && r.data_termino && !r.data_encerramento && norm(r.contrato) !== "encerrado").map(r => ({ ...r, faltam: dias(hoje, r.data_termino) }));
  const emDias = n => n < 0 ? `venceu há ${int(-n)} dia${-n === 1 ? "" : "s"}` : n === 0 ? "vence hoje" : `vence em ${int(n)} dia${n === 1 ? "" : "s"}`;
  function alertas() {
    const L = listaVencendo(), v30 = L.filter(r => r.faltam >= 0 && r.faltam <= 30), venc = L.filter(r => r.faltam < 0);
    const badge = $c("ce-badge"); if (badge) { badge.hidden = !(v30.length + venc.length); badge.textContent = v30.length + venc.length; badge.title = `${v30.length} contrato(s) vencendo em até 30 dias · ${venc.length} vencido(s) sem encerrar`; }
    $c("ce-alerta").innerHTML = (v30.length || venc.length) ? `<div class="tp-aviso-caixa"><strong>🔔 ${int(v30.length)} contrato(s) de estágio vencem nos próximos 30 dias${venc.length ? ` e ${int(venc.length)} já venceram sem data de encerramento` : ""}.</strong>
      <ul>${[...venc, ...v30].sort((a, b) => a.faltam - b.faltam).slice(0, 6).map(r => `<li>${esc(nomeP(r.nome))} · ${esc(r.emp)} · termina ${dataBR(r.data_termino)} (${emDias(r.faltam)}) · ${esc(r.resp)}</li>`).join("")}</ul>
      <small>Lista completa em "Contratos vencendo", no fim desta aba.</small></div>` : "";
  }
  function vencimentos() {
    const L = listaVencendo().filter(r => vencDias === 0 ? r.faltam < 0 : r.faltam >= 0 && r.faltam <= vencDias).sort((a, b) => a.faltam - b.faltam);
    $c("ce-venc").innerHTML = tabela([{ t: "Estagiário(a)" }, { t: "Empresa" }, { t: "Cidade" }, { t: "Curso" }, { t: "Início" }, { t: "Término" }, { t: "Situação" }, { t: "Responsável" }, { t: "Mensalidade", n: 1 }],
      L.map(r => [esc(nomeP(r.nome)), esc(r.emp), esc(r.cidade || ""), esc(r.curso || ""), dataBR(r.data_inicio), dataBR(r.data_termino),
        `<span class="tp-tag ${r.faltam < 0 || r.faltam <= 15 ? "vermelho" : r.faltam <= 30 ? "laranja" : "verde"}">${emDias(r.faltam)}</span>`, esc(r.resp), brl(r.taxa_mensal)]),
      vencDias === 0 ? "Nenhum contrato vencido sem encerramento. 🎉" : `Nenhum contrato vencendo em até ${vencDias} dias.`);
  }

  /* ---------------- VAGAS E RECRUTAMENTO ---------------- */
  function renderVagas() {
    const V = vagasF(), T = vagasF(true), c = cicloRef();
    const ab = T.filter(r => r.grupo === "Em aberto"), sb = T.filter(r => r.grupo === "Stand by");
    const fe = V.filter(r => r.grupo === "Fechada"), ca = V.filter(r => r.grupo === "Cancelada");
    const env = V.filter(r => r.abertura && r.data_envio).map(r => dias(r.abertura, r.data_envio)).filter(x => x >= 0);
    const fec = fe.filter(r => r.abertura && r.data_fechamento).map(r => dias(r.abertura, r.data_fechamento)).filter(x => x >= 0);
    const antC = T.filter(r => r.ciclo === cicloAnt(c)).length, esteC = T.filter(r => r.ciclo === c).length;
    const idade = media(ab.filter(r => r.abertura).map(r => dias(r.abertura, hoje)));
    $c("ce-kpis-v").innerHTML =
      kpi("Vagas abertas agora", int(ab.length), `abertas em média há ${diasTxt(idade)} · ${int(sb.length)} em stand by`) +
      kpi(`Vagas abertas · ${cicloRot(c)}`, int(esteC), varTxt(esteC, antC)) +
      kpi(fCic() ? `Fechadas · ${cicloRot(c)}` : "Fechadas", int(fe.length), `${pctTxt(fe.length, V.length)} das vagas do filtro`, "destaque") +
      kpi("Canceladas", int(ca.length), `${pctTxt(ca.length, V.length)} das vagas do filtro`, ca.length / Math.max(1, V.length) > .3 ? "alerta" : "") +
      kpi("Até enviar candidatos", diasTxt(media(env)), `média · ${int(env.length)} vagas com envio`) +
      kpi("Até fechar a vaga", diasTxt(media(fec)), `média das ${int(fec.length)} fechadas`);
    graficoVagas(); funil(V); graficoTempo();
    const top = (chave, n) => [...new Set(V.map(chave))].map(k => ({ k, v: V.filter(r => chave(r) === k).length, f: V.filter(r => chave(r) === k && r.grupo === "Fechada").length })).sort((a, b) => b.v - a.v).slice(0, n);
    empilhado("ce-g-emp", "ce-g-emp-caixa", r => r.emp, V, 15); empilhado("ce-g-curso", "ce-g-curso-caixa", r => r.cursoN, V, 12);
    barrasH("ce-g-cid", "ce-g-cid-caixa", top(r => r.cidadeN, 12), "#5b8fd6", x => `${int(x.v)} · ${pctTxt(x.f, x.v)} fech.`);
    const can = V.filter(r => r.canal && !/cancel/i.test(r.canal)); const canais = [...new Set(can.map(r => r.canal.trim()))].map(k => ({ k, v: can.filter(r => r.canal.trim() === k).length })).sort((a, b) => b.v - a.v);
    barrasH("ce-g-canal", "ce-g-canal-caixa", canais, "#9b6bd6", x => `${int(x.v)} · ${pctTxt(x.v, can.length)}`);
    const mot = [...new Set(ca.map(r => motivoDe(r.observacao)))].map(k => ({ k, v: ca.filter(r => motivoDe(r.observacao) === k).length })).sort((a, b) => b.v - a.v);
    barrasH("ce-g-motivo", "ce-g-motivo-caixa", mot, "#d6574f", x => `${int(x.v)} · ${pctTxt(x.v, ca.length)}`);
    recrutadoras(V); antigas(T); listaStandby();
  }
  function graficoVagas() {
    const T = vagasF(true), cs = [...new Set(T.map(r => r.ciclo).filter(Boolean))].filter(c => c <= ciclo(hoje)).sort(), sel = fCic();
    const grupos = ["Fechada", "Em aberto", "Stand by", "Cancelada"], tot = cs.map(c => T.filter(r => r.ciclo === c).length), fe = cs.map(c => T.filter(r => r.ciclo === c && r.grupo === "Fechada").length);
    novo("ce-g-vagas", { type: "bar", data: { labels: cs.map(cicloRot), datasets: grupos.map(g => ({ label: g, data: cs.map(c => T.filter(r => r.ciclo === c && r.grupo === g).length), backgroundColor: cs.map(c => sel && c !== sel ? COR[g] + "55" : COR[g]), borderRadius: 4, borderSkipped: false, maxBarThickness: 54 })) },
      plugins: [{ id: "ceVagTopo", afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textAlign = "center";
        cs.forEach((c, i) => { let y = Infinity, x = null; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { y = Math.min(y, el.y); x = el.x; } }); if (x == null) return;
          ctx.fillStyle = TINTA; ctx.font = `900 12.5px ${fonte}`; ctx.fillText(int(tot[i]), x, y - 20); ctx.fillStyle = "#16835b"; ctx.font = `800 10.5px ${fonte}`; ctx.fillText(`${pctTxt(fe[i], tot[i])} fech.`, x, y - 7); }); ctx.restore(); } }],
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 34 } }, scales: { x: { ...eixoX, stacked: true }, y: { stacked: true, display: false, grace: "12%" } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 4, color: "#fff", font: { family: fonte, weight: "800", size: 10.5 } }, tooltip: { ...dica, mode: "index", callbacks: { title: it => cicloLongo(cs[it[0].dataIndex]) } } } } });
  }
  function funil(V) {
    const n = V.length, env = V.filter(r => r.data_envio || r.grupo === "Fechada").length, fe = V.filter(r => r.grupo === "Fechada").length;
    const etapa = (rot, v, cor, sub) => `<div class="ce-etapa"><div class="ce-etapa-barra" style="width:${n ? Math.max(8, v / n * 100) : 0}%;background:${cor}"><b>${int(v)}</b></div><span>${rot}<small>${sub}</small></span></div>`;
    $c("ce-funil").innerHTML = etapa("Vagas abertas", n, "#3d7fd1", "100%") + etapa("Receberam candidatos", env, "#5b8fd6", `${pctTxt(env, n)} das abertas`) + etapa("Fechadas", fe, "#1f9d6b", `${pctTxt(fe, env)} das que receberam candidatos · ${pctTxt(fe, n)} do total`);
  }
  function graficoTempo() {
    const T = vagasF(true), cs = [...new Set(T.map(r => r.ciclo).filter(Boolean))].filter(c => c <= ciclo(hoje)).sort();
    const env = cs.map(c => { const v = media(T.filter(r => r.ciclo === c && r.abertura && r.data_envio).map(r => dias(r.abertura, r.data_envio)).filter(x => x >= 0)); return v == null ? null : Math.round(v * 10) / 10; });
    const fec = cs.map(c => { const v = media(T.filter(r => r.ciclo === c && r.grupo === "Fechada" && r.abertura && r.data_fechamento).map(r => dias(r.abertura, r.data_fechamento)).filter(x => x >= 0)); return v == null ? null : Math.round(v * 10) / 10; });
    novo("ce-g-tempo", { type: "line", data: { labels: cs.map(cicloRot), datasets: [
        { label: "Até enviar candidatos", data: env, borderColor: "#3d7fd1", backgroundColor: "#3d7fd1", borderWidth: 3, tension: .35, pointRadius: 4, spanGaps: true },
        { label: "Até fechar a vaga", data: fec, borderColor: "#1f9d6b", backgroundColor: "#1f9d6b", borderWidth: 3, tension: .35, pointRadius: 4, spanGaps: true }] },
      options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 20, right: 10 } }, scales: { x: eixoX, y: { display: false, beginAtZero: true, grace: "15%" } },
        plugins: { legend: legenda, datalabels: { display: "auto", align: "top", color: c => c.dataset.borderColor, font: { family: fonte, weight: "800", size: 10.5 }, formatter: v => v == null ? "" : `${int(v)}d` }, tooltip: { ...dica, mode: "index", callbacks: { label: x => ` ${x.dataset.label}: ${diasTxt(x.raw)}` } } } } });
  }
  function empilhado(id, caixaId, chave, V, n) {
    const itens = [...new Set(V.map(chave))].map(k => ({ k, t: V.filter(r => chave(r) === k).length })).sort((a, b) => b.t - a.t).slice(0, n);
    const caixa = $c(caixaId); if (caixa) caixa.style.height = `${Math.max(220, itens.length * 30 + 70)}px`;
    const grupos = ["Fechada", "Em aberto", "Stand by", "Cancelada"];
    novo(id, { type: "bar", data: { labels: itens.map(x => corta(x.k, 34)), datasets: grupos.map(g => ({ label: g, data: itens.map(x => V.filter(r => chave(r) === x.k && r.grupo === g).length), backgroundColor: COR[g], borderRadius: 3, borderSkipped: false, barThickness: 18 })) },
      plugins: [{ id: "ceFim" + id, afterDatasetsDraw(ch) { const { ctx } = ch; ctx.save(); ctx.textBaseline = "middle"; ctx.font = `800 11.5px ${fonte}`; ctx.fillStyle = TINTA;
        itens.forEach((x, i) => { let xm = 0, y = 0; ch.data.datasets.forEach((_, d) => { const el = ch.getDatasetMeta(d).data[i]; if (el && !ch.getDatasetMeta(d).hidden) { xm = Math.max(xm, el.x); y = el.y; } }); ctx.fillText(`${int(x.t)} · ${pctTxt(V.filter(r => chave(r) === x.k && r.grupo === "Fechada").length, x.t)} fech.`, xm + 6, y); }); ctx.restore(); } }],
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, layout: { padding: { right: 96 } }, scales: { x: { stacked: true, display: false }, y: { ...eixo, stacked: true, ticks: { ...eixo.ticks, font: { family: fonte, weight: "700", size: 10.5 } } } },
        plugins: { legend: legenda, datalabels: { display: c => c.dataset.data[c.dataIndex] >= 3, color: "#fff", font: { family: fonte, weight: "800", size: 10 } }, tooltip: { ...dica, mode: "index", callbacks: { title: it => itens[it[0].dataIndex].k } } } } });
  }
  function recrutadoras(V) {
    const rs = [...new Set(V.map(r => r.recrutadora))].map(n => { const R = V.filter(r => r.recrutadora === n);
      return { n, t: R.length, f: R.filter(r => r.grupo === "Fechada").length, a: R.filter(r => r.grupo === "Em aberto" || r.grupo === "Stand by").length, c: R.filter(r => r.grupo === "Cancelada").length,
        env: media(R.filter(r => r.abertura && r.data_envio).map(r => dias(r.abertura, r.data_envio)).filter(x => x >= 0)), fec: media(R.filter(r => r.grupo === "Fechada" && r.abertura && r.data_fechamento).map(r => dias(r.abertura, r.data_fechamento)).filter(x => x >= 0)) }; }).sort((a, b) => b.t - a.t);
    $c("ce-recr").innerHTML = tabela([{ t: "Recrutadora" }, { t: "Vagas", n: 1 }, { t: "Fechadas", n: 1 }, { t: "Abertas", n: 1 }, { t: "Cancel.", n: 1 }, { t: "% fech.", n: 1 }, { t: "Até enviar", n: 1 }, { t: "Até fechar", n: 1 }],
      rs.map(x => [`<strong>${esc(x.n)}</strong>`, int(x.t), int(x.f), int(x.a), int(x.c), pctTxt(x.f, x.t), diasTxt(x.env), diasTxt(x.fec)]));
  }
  function antigas(T) {
    const L = T.filter(r => (r.grupo === "Em aberto" || r.grupo === "Stand by") && r.abertura).sort((a, b) => a.abertura.localeCompare(b.abertura));
    $c("ce-antigas").innerHTML = tabela([{ t: "ID" }, { t: "Empresa" }, { t: "Cidade" }, { t: "Curso" }, { t: "Recrutadora" }, { t: "Status" }, { t: "Aberta em" }, { t: "Enviou candidatos?" }, { t: "Aberta há", n: 1 }],
      L.slice(0, 40).map(r => { const d = dias(r.abertura, hoje); return [esc(r.id_vaga), esc(corta(r.emp, 34)), esc(r.cidade || ""), esc(r.cursoN), esc(r.recrutadora), esc(r.status || ""), dataBR(r.abertura), r.data_envio ? `sim · ${dataBR(r.data_envio)}` : `<span class="tp-tag laranja">ainda não</span>`,
        `<span class="tp-tag ${d > 60 ? "vermelho" : d > 30 ? "laranja" : "cinza"}">${int(d)} dias</span>`]; }), "Nenhuma vaga aberta.") + (L.length > 40 ? `<p class="tp-vazio">Mostrando as 40 mais antigas de ${int(L.length)}.</p>` : "");
  }
  function listaStandby() {
    const a = vagasF(true).filter(r => r.grupo === "Stand by").map(r => ({ id: r.id_vaga, emp: r.emp, cidade: r.cidade, curso: r.cursoN, rec: r.recrutadora, desde: r.abertura, origem: "Recrutamento" }));
    const ids = new Set(a.map(x => String(x.id)));
    const b = standby.filter(r => norm(r.situacao).replace(/\s/g, "") === "standby" && !ids.has(String(r.id_vaga)) && (!fCid() || r.cidade === fCid()))
      .map(r => ({ id: r.id_vaga, emp: nomeEmp(r.empresa), cidade: r.cidade, curso: vagas.find(v => String(v.id_vaga) === String(r.id_vaga))?.cursoN || "—", rec: nomeP(r.recrutadora) || "—", desde: r.criado, origem: "Rec. Vagas" }));
    const L = [...a, ...b].sort((x, y) => (x.desde || "").localeCompare(y.desde || ""));
    $c("ce-standby").innerHTML = tabela([{ t: "ID" }, { t: "Empresa" }, { t: "Cidade" }, { t: "Curso" }, { t: "Recrutadora" }, { t: "Aberta em" }, { t: "Dias parada", n: 1 }, { t: "Aba" }],
      L.map(x => { const d = x.desde ? dias(x.desde, hoje) : null; return [esc(x.id), esc(x.emp), esc(x.cidade || ""), esc(x.curso), esc(x.rec), dataBR(x.desde), d == null ? "—" : `<span class="tp-tag ${d > 90 ? "vermelho" : d > 30 ? "laranja" : "cinza"}">${int(d)} dias</span>`, x.origem]; }),
      "Nenhuma vaga em stand by.");
  }

  function exportar() {
    if (!carregado || typeof window.baixarExcel !== "function") return;
    const C = contF(), cs = ciclosDoGrafico();
    window.baixarExcel("central-de-estagio.xlsx", [
      { nome: "Fechamentos", titulo: "Central de Estágio por fechamento (25 a 24)", colunas: [{ titulo: "Fechamento" }, { titulo: "Vagas abertas", tipo: "inteiro" }, { titulo: "Contratos novos", tipo: "inteiro" }, { titulo: "Encerrados", tipo: "inteiro" }, { titulo: "Ativos", tipo: "inteiro" }, { titulo: "Mensalidades", tipo: "moeda" }, { titulo: "Matrículas", tipo: "moeda" }, { titulo: "Total", tipo: "moeda" }],
        linhas: cs.map(c => { const v = valoresDo(c, C); return [cicloLongo(c), vagasF(true).filter(r => r.ciclo === c).length, v.novos, v.enc, v.ativos, v.mens, v.matr, v.total]; }) },
      { nome: "Contratos", titulo: "Contratos", colunas: ["ID", "Estagiário(a)", "Empresa", "Cidade", "Curso", "Instituição", "Status", "Início", "Término", "Encerramento", "Responsável", "Tipo", "Repasse", "Processo/Indicação"].map(t => ({ titulo: t })).concat([{ titulo: "Bolsa", tipo: "moeda" }, { titulo: "Matrícula", tipo: "moeda" }, { titulo: "Mensalidade", tipo: "moeda" }]),
        linhas: C.map(r => [r.id_contrato, nomeP(r.nome), r.emp, r.cidade, r.curso, r.ies, r.status, dataBR(r.data_inicio), dataBR(r.data_termino), dataBR(r.data_encerramento), r.resp, r.tipo, r.repasse, r.p_ou_i, Number(r.valor_bolsa) || 0, Number(r.matricula) || 0, Number(r.taxa_mensal) || 0]) },
      { nome: "Vagas", titulo: "Vagas", colunas: ["ID", "Abertura", "Fechamento (ciclo)", "Empresa", "Cidade", "Curso", "Recrutadora", "Status", "Tipo", "Envio", "Fechada em", "Canal", "Motivo (canceladas)"].map(t => ({ titulo: t })),
        linhas: vagasF().map(r => [r.id_vaga, dataBR(r.abertura), cicloRot(r.ciclo), r.emp, r.cidade, r.cursoN, r.recrutadora, r.status, r.tipo, dataBR(r.data_envio), dataBR(r.data_fechamento), r.canal || "", r.grupo === "Cancelada" ? motivoDe(r.observacao) : ""]) },
      { nome: "Vencimentos", titulo: "Contratos vencendo", colunas: ["Estagiário(a)", "Empresa", "Curso", "Início", "Término", "Dias", "Responsável"].map(t => ({ titulo: t })),
        linhas: listaVencendo().sort((a, b) => a.faltam - b.faltam).map(r => [nomeP(r.nome), r.emp, r.curso || "", dataBR(r.data_inicio), dataBR(r.data_termino), r.faltam, r.resp]) }
    ]);
  }

  window.configurarCentral = () => configurar().catch(e => console.error("Central de Estágio:", e));
})();
