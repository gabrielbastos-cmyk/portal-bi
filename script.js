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
    let subsedeMapa = new Map();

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
      const ordem = ["carteira", "leads", "vagas", "substituicoes"];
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
        "leads-section", "leads-nav-link"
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
          const { error } = await sb.auth.signOut();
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

    function moduloPermitido(moduleKey) {
      if (currentProfile?.role === "admin") return true;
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
        (currentProfile?.role !== "supervisor" && Boolean(currentUser));
      if (section) section.hidden = !allowed;
      if (nav) nav.hidden = !allowed;
      if (allowed && typeof window.inicializarVagasAprendiz === "function") window.inicializarVagasAprendiz();

      const dashboardsHidden = currentProfile?.role === "supervisor" && !moduloPermitido("dashboards");
      const dashboardsNav = document.querySelector('a[href="#dashboards"]');
      const dashboardsSection = $("dashboards");
      if (dashboardsNav) dashboardsNav.hidden = dashboardsHidden;
      if (dashboardsSection) dashboardsSection.hidden = dashboardsHidden;

      const carteiraSection = $("carteira-consultores-section");
      const carteiraNav = $("carteira-consultores-nav-link");
      const carteiraAllowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("carteira_consultores")) ||
        (currentProfile?.role !== "supervisor" && Boolean(currentUser));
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
      configurarAcessoMetasAprendiz();
      configurarAcessoMetasEstagio();
      if (typeof window.configurarAcessoLeads === "function") {
        window.configurarAcessoLeads().catch(error => console.error("Leads:", error));
      }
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
        throw new Error(`Falha na operação portal-admin${status}: ${error.message || "verifique a implantação e os logs da Edge Function."}`);
      }
      if (data?.error) throw new Error(data.error);
      return data;
    }

    async function carregarAdministracao() {
      try {
        const result = await adminCall("list_users");
        adminUsers = result.users || [];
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
        deleteButton.style.marginTop = "10px";
        $("permission-user").insertAdjacentElement("afterend", deleteButton);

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
      { key: "dashboards", label: "Dashboards" },
      { key: "leads", label: "Geração de Leads (somente as subsedes autorizadas)" }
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
      });

      subsedeList.replaceChildren();
      KNOWN_SUBSEDES.forEach(subsede => {
        const label = document.createElement("label");
        label.className = "permission-option";
        label.dataset.subsede = subsede.toLocaleLowerCase("pt-BR");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.name = "supervisor-subsede";
        input.value = subsede;
        input.checked = subsedes.includes(subsede);
        const span = document.createElement("span");
        span.textContent = subsede;
        label.append(input, span);
        subsedeList.appendChild(label);
      });
      filtrarSubsedes();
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
          renderizarOpcoesSupervisor(
            Array.isArray(result.module_keys) ? result.module_keys : [],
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
            const module_keys = [...$("permission-module-list").querySelectorAll('input[name="supervisor-module"]:checked')].map(i => i.value);
            const subsedes = [...$("permission-subsede-list").querySelectorAll('input[name="supervisor-subsede"]:checked')].map(i => i.value);
            // Listas vazias são permitidas: isso possibilita retirar totalmente o acesso a módulos ou subsedes.
            const dashboard_ids = [...$("permission-dashboard-list").querySelectorAll('input[name="supervisor-dashboard"]:checked')].map(i => i.value);
            await adminCall("set_supervisor_access", { user_id: userId, module_keys, subsedes });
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

    function configurarAcessoSubstituicoes() {
      const section = $("substituicoes-section");
      const nav = $("substituicoes-nav-link");
      if (!section || !nav) return;

      const allowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("substituicoes")) ||
        (currentProfile?.role !== "supervisor" && allDashboards.some(dashboardEhSubstituicoes));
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

      const all = [];
      const pageSize = 1000;
      let offset = 0;

      while (true) {
        const { data, error } = await sb.from(SUB_VIEW)
          .select(SUB_FIELDS.join(","))
          .range(offset, offset + pageSize - 1);

        if (error) throw error;
        const page = data || [];
        all.push(...page);
        if (page.length < pageSize) break;
        offset += pageSize;
      }

      subRegistros = all.map(normalizarRegistroSubstituicao);
      subPaginaAtual = 1;
      preencherFiltrosSubstituicoes();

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
        plugins: [...(config.plugins || []), pluginRotulosSubstituicoes]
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

      const meses = ordenarPeriodosMensais(agruparContagem(rows, r => r._mes));
      const datasets = [
        { label: "Fechadas no período correto", key: r => r._realizadaCerta, color: "#16835b" },
        { label: "Fechadas em outro período", key: r => r._realizadaOutro, color: "#7b61a8" },
        { label: "Pendentes", key: r => !r._realizada && !r._atrasada, color: "#3678c8" },
        { label: "Em atraso", key: r => r._atrasada, color: "#c94c4c" }
      ];

      criarGraficoSubstituicoes("sub-grafico-mensal", {
        type: "line",
        data: {
          labels: meses.map(item => item[0]),
          datasets: datasets.map(d => ({
            label: d.label,
            data: meses.map(([mes]) => rows.filter(r => r._mes === mes && d.key(r)).length),
            borderColor: d.color,
            backgroundColor: d.color + "20",
            pointBackgroundColor: d.color,
            pointRadius: 4,
            pointHoverRadius: 6,
            borderWidth: 2,
            tension: 0.25
          }))
        },
        options: opcoesGraficoSubstituicoes()
      });

      const subsedes = agruparContagem(rows, r => r.subsede).slice(0, 12);
      criarGraficoSubstituicoes("sub-grafico-subsede", {
        type: "bar",
        data: {
          labels: subsedes.map(i => i[0]),
          datasets: [{ label: "Registros", data: subsedes.map(i => i[1]), backgroundColor: "#3678c8", borderRadius: 5 }]
        },
        options: { ...opcoesGraficoSubstituicoes(), indexAxis: "y" }
      });

      const motivos = agruparContagem(rows, r => r.motivo || "Não informado").slice(0, 10);
      criarGraficoSubstituicoes("sub-grafico-motivos", {
        type: "bar",
        data: {
          labels: motivos.map(i => i[0]),
          datasets: [{ label: "Registros", data: motivos.map(i => i[1]), backgroundColor: "#244b78", borderRadius: 5 }]
        },
        options: { ...opcoesGraficoSubstituicoes(), indexAxis: "y" }
      });

      const certas = rows.filter(r => r._realizadaCerta).length;
      const outras = rows.filter(r => r._realizadaOutro).length;
      const pendentes = rows.filter(r => !r._realizada && !r._atrasada).length;
      const atrasadas = rows.filter(r => r._atrasada).length;

      criarGraficoSubstituicoes("sub-grafico-situacao", {
        type: "doughnut",
        data: {
          labels: ["Fechadas no período correto", "Fechadas em outro período", "Pendentes", "Em atraso"],
          datasets: [{
            data: [certas, outras, pendentes, atrasadas],
            backgroundColor: ["#16835b", "#7b61a8", "#3678c8", "#c94c4c"],
            borderWidth: 0
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: "bottom" }, tooltip: { enabled: true }, datalabels: { display: false } }
        }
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

    function configurarAcessoEaD() {
      const section = $("ead-section");
      const nav = $("ead-nav-link");
      if (!section || !nav) return;

      const allowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" && moduloPermitido("ead")) ||
        (currentProfile?.role !== "supervisor" && allDashboards.some(dashboardEhEaD));
      section.hidden = !allowed;
      nav.hidden = !allowed;

      if (allowed && !eadInicializado) {
        eadInicializado = true;
        prepararInterfaceEaD();
        carregarAnaliseEaD().catch(error => mostrarMensagemEaD(friendlyError(error), "error"));
      }
    }

    function prepararInterfaceEaD() {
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

      ["ead-filtro-uf", "ead-filtro-distancia", "ead-filtro-potencial"].forEach(id => {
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

      return presencialGeoRegistros.filter(row =>
        (!municipio ||
          normalize(row.municipio).includes(municipio) ||
          normalize(row.nome_unidade).includes(municipio) ||
          normalize(row.subsede).includes(municipio)) &&
        (!uf || String(row.uf || "") === uf)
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
      const distancia = numeroSeguro(r.distancia_km);
      const potencial = numeroSeguro(r.potencial_cota);

      const distanciaTexto = distancia === null
        ? "Não informada"
        : `${distancia.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} km`;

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
        ["Distância registrada", distanciaTexto],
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

    function eadMapaObterMunicipiosProximos(selecionado) {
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
                    ${distancia} km em linha reta ·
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
            Distâncias calculadas em linha reta pelas coordenadas dos municípios,
            considerando o limite de ${EAD_RAIO_PROXIMIDADE_KM} km.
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
        const { data, error } = await sb.from(PRESENCIAL_TURMAS_TABLE)
          .select("unidade_key, curso_chave, status_turma, atualizado_em, atualizado_por")
          .limit(10000);
        if (error) throw error;
        (data || []).forEach(item => {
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
        const { data, error } = await sb
          .from(PRESENCIAL_PROTOCOLOS_TABLE)
          .select("id, registro_id, origem, unidade_id, municipio, uf, subsede, curso, protocolo, nome_arquivo, storage_path, created_at")
          .order("created_at", { ascending: false });
        if (error) throw error;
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
        const documentoEaD = documentoCorrespondente && normalize(documentoCorrespondente.origem) === "ead"
          ? documentoCorrespondente
          : null;
        const registroKey = String(documentoEaD?.registro_id || protocoloRegistroKey(row));
        const origem = documentoEaD ? "ead" : protocoloOrigem(row);
        const antigo = presencialProtocolosCache.get(registroKey) || documentoCorrespondente;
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
            presencialUltimaConsulta.unidadeId || ""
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
        const chave = `${normalize(municipio)}|${normalize(uf)}|${normalize(subsede)}|${identificadorUnidade}`;

        if (!grupos.has(chave)) {
          const rotuloUnidade = identificadorCuritiba === "curitiba-centro"
            ? "Curitiba — Centro"
            : identificadorCuritiba === "curitiba-sede"
              ? "Curitiba — Sede"
              : presencialRotuloCartao(row);

          grupos.set(chave, {
            municipio,
            uf,
            identificadorCuritiba,
            identificadorUnidade,
            rotuloUnidade,
            nomeUnidade,
            endereco: presencialEnderecoExibicao(row),
            registros: new Map(),
            unidades: new Set([identificadorUnidade]),
            cursos: new Set()
          });
        }

        const grupo = grupos.get(chave);
        const chaveCurso = presencialChaveCursoUnico(row);
        if (!grupo.registros.has(chaveCurso)) {
          grupo.registros.set(chaveCurso, row);
          const curso = normalize(row.curso);
          if (curso) grupo.cursos.add(curso);
        }
      });

      return [...grupos.values()].map(grupo => {
        const registrosUnicos = [...grupo.registros.values()];
        return {
          ...grupo,
          registros: registrosUnicos,
          totalCursosAprovados: registrosUnicos.length,
          totalCursosDiferentes: grupo.cursos.size,
          totalUnidades: 1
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
            <strong>${escaparHTML(item.rotuloUnidade || item.municipio)} - ${escaparHTML(item.uf)}</strong>
            <small>
              ${item.totalCursosAprovados.toLocaleString("pt-BR")} cursos aprovados
              · ${item.totalUnidades.toLocaleString("pt-BR")} unidades
            </small>
            ${presencialHtmlEndereco(item.registros?.[0])}
          </div>
          <button
            type="button"
            class="ead-presencial-consultar"
            data-presencial-municipio="${escaparHTML(item.municipio)}"
            data-presencial-uf="${escaparHTML(item.uf)}"
            data-presencial-subsede="${escaparHTML(subsede)}"
            data-presencial-unidade-curitiba="${escaparHTML(item.identificadorCuritiba || "")}"
            data-presencial-unidade-id="${escaparHTML(item.identificadorUnidade || "")}"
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

    function presencialRenderizarCursosDoMunicipio(municipio, uf, subsede, unidadeCuritiba = "", unidadeId = "", cursoSelecionado = "") {
      const container = $("ead-mapa-detalhes");
      if (!container) return;

      const registros = presencialRegistrosAprovados().filter(row =>
        normalize(row.municipio) === normalize(municipio) &&
        normalize(row.uf) === normalize(uf) &&
        presencialSubsedeCompativel(row.subsede, subsede) &&
        (!unidadeCuritiba || presencialIdentificadorUnidadeCuritiba(row) === unidadeCuritiba) &&
        (!unidadeId || presencialIdentificadorAgrupamento(row) === unidadeId) &&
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

      presencialUltimaConsulta = { municipio, uf, subsede, unidadeCuritiba, unidadeId };
      const unidades = new Set(registrosExibicao.map(presencialIdentificadorAgrupamento).filter(Boolean));

      const cursosHtml = registrosExibicao.map((row, index) => {
        const status = presencialStatusExibicao(row);
        const portaria = row.portaria || row.numero_portaria || row.portaria_autorizacao || "";
        return `
          <article class="ead-presencial-curso">
            <div class="ead-presencial-curso-topo">
              <strong>${index + 1}. ${escaparHTML(valorTexto(row.curso, "Curso não informado"))}</strong>
              <span>${escaparHTML(status)}</span>
            </div>
            <div class="ead-presencial-curso-grade">
              <div><small>Unidade</small><strong>${escaparHTML(presencialRotuloUnidade(row))}</strong></div>
              <div><small>CNPJ</small><strong>${escaparHTML(presencialFormatarCnpjPortal(presencialCnpjUnidade(row)))}</strong></div>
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
            <h4>${escaparHTML(unidadeCuritiba === "curitiba-centro" ? "Curitiba — Centro" : unidadeCuritiba === "curitiba-sede" ? "Curitiba — Sede" : municipio)} - ${escaparHTML(uf)}</h4>
            <p>${cursoSelecionado ? `Curso pesquisado: ${escaparHTML(cursoSelecionado)} · ` : ""}Cursos presenciais aprovados · Subsede ${escaparHTML(subsede)}</p>
          </div>
          <button type="button" class="ead-mapa-botao" id="ead-presencial-voltar-subsede">← Voltar à pesquisa</button>
        </div>

        <div class="ead-presencial-resumo">
          <span><strong>${registrosExibicao.length.toLocaleString("pt-BR")}</strong> cursos aprovados</span>
          <span><strong>${unidades.size.toLocaleString("pt-BR")}</strong> unidades</span>
        </div>

        <div class="ead-presencial-lista-cursos">
          ${cursosHtml || '<p class="ead-presencial-vazio">Nenhum curso aprovado encontrado para este município e subsede.</p>'}
        </div>
      `;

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
              <strong>${escaparHTML(item.rotuloUnidade || item.municipio)} - ${escaparHTML(item.uf)}</strong>
              <small>${item.totalCursosAprovados.toLocaleString("pt-BR")} cursos aprovados · ${item.totalUnidades.toLocaleString("pt-BR")} unidades</small>
            </div>
            <button type="button" class="ead-presencial-consultar"
              data-presencial-municipio="${escaparHTML(item.municipio)}"
              data-presencial-uf="${escaparHTML(item.uf)}"
              data-presencial-subsede="${escaparHTML(subsede)}"
              data-presencial-unidade-curitiba="${escaparHTML(item.identificadorCuritiba || "")}"
              data-presencial-unidade-id="${escaparHTML(item.identificadorUnidade || "")}">Consultar</button>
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
            botao.dataset.presencialCurso || ""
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

      const distancia = numeroSeguro(r.distancia_km);
      const potencial = numeroSeguro(r.potencial_cota);

      const distanciaTexto = distancia === null
        ? "Não informada"
        : `${distancia.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} km`;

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
        ["Distância registrada", distanciaTexto],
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
          A distância apresentada é a registrada na base e não representa necessariamente uma distância rodoviária.
        </p>

        ${secaoCursos}
        ${secaoProtocolos}
        ${secaoProximos}
        ${presencialRenderizarBlocoSubsede(r, ponto)}
      `;

      eadVincularGerenciadorProtocolos();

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
      const ponto = eadMapaEncontrarPonto(r);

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
            <strong>Distância em linha reta:</strong> ${distanciaTexto} km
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

        if (mostrarPresencial && eadMapaMarcadoresPresencial) {
          const porUnidade = new Map();
          (registrosPresenciais || []).forEach(row => {
            const latitude = numeroSeguro(row.latitude);
            const longitude = numeroSeguro(row.longitude);
            if (latitude === null || longitude === null) return;
            const nomeUnidadeNormalizado = normalize(row.nome_unidade || row.unidade || row.nome || "");
            const municipioNormalizado = normalize(row.municipio || "");
            const subsedeNormalizada = normalize(row.subsede || "");

            // Usa a mesma chave do restante do painel: Centro e Sede de Curitiba
            // permanecem separados mesmo quando compartilham identificador/endereço.
            const key = presencialChaveUnidade(row);
            if (!key) return;
            if (!porUnidade.has(key)) porUnidade.set(key, { row, cursos: new Set(), rows: [] });
            const item = porUnidade.get(key);
            if (row.curso) item.cursos.add(String(row.curso).trim());
            item.rows.push(row);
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
            const cor = ativa ? "#16835b" : "#c62828";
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
              `<div class="ead-popup-linha"><strong>Cursos vinculados:</strong> ${cursos.size || rows.length}</div>` +
              `<div class="ead-popup-linha" style="margin-top:7px;color:#60758b">Clique no marcador para consultar os cursos e protocolos.</div>`;
            const marker = window.L.marker([lat, lng], { icon: eadMapaIcone(cor), title: `${nome} — ${ativa ? "Ativa" : "Fechada"}` });
            marker.bindPopup(popup);
            marker.on("click", () => {
              const detalhes = $("ead-mapa-detalhes");
              if (detalhes) {
                const safe = value => escaparHTML(String(value ?? ""));
                const valor = value => value !== null && value !== undefined && String(value).trim() !== "" ? safe(value) : "Não informado";
                const statusTexto = item => presencialStatusExibicao(item);
                const statusClasse = item => {
                  const st = normalize(statusTexto(item));
                  if (st.includes("aprovado") || st.includes("validado") || st.includes("deferido")) return "ead-status-aprovado";
                  if (st.includes("pendente") || st.includes("aguardando")) return "ead-status-pendente";
                  return "ead-status-outro";
                };
                const aprovados = rows.filter(item => presencialStatusAprovado(item)).length;
                const cnpj = row.cnpj ? safe(row.cnpj) : "Não informado";
                const cursosHtml = rows.map((item, index) => {
                  const campos = [
                    ["Protocolo", item.protocolo],
                    ["Data de aprovação / protocolo", item.data_aprovacao || item.data_protocolo],
                    ["Validade", item.validade],
                    ["CBO", item.cbo],
                    ["Portaria", item.portaria],
                    ["Status original", item.status_original],
                    ["Status normalizado", item.status_normalizado],
                    ["Status no mapa", item.status_mapa]
                  ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "");
                  const dados = campos.length
                    ? campos.map(([label, value]) => `<div class="ead-curso-dado"><small>${safe(label)}</small><strong>${safe(value)}</strong></div>`).join("")
                    : `<div class="ead-curso-dado"><small>Detalhes</small><strong>Não há protocolo ou validação informado para este registro.</strong></div>`;
                  const avisoCaptacaoProducao = normalize(item.curso || "").includes("producao")
                    ? `<div class="ead-curso-dado ead-curso-dado-captacao"><small>ABERTURA DA TURMA</small><strong>Necessário captar 15 jovens para abertura</strong></div>`
                    : "";
                  const documento = presencialStatusAprovado(item)
                    ? presencialDocumentoDoRegistro(item)
                    : null;
                  const linkProtocolo = presencialStatusAprovado(item) ? presencialLinkProtocolo(item) : "";
                  const acaoProtocolo = documento?.storage_path
                    ? `<button type="button" class="ead-presencial-baixar-protocolo" data-presencial-doc-index="${index}"><span aria-hidden="true">↓</span> Baixar protocolo validado</button>`
                    : linkProtocolo
                      ? `<a class="ead-presencial-baixar-protocolo" href="${safe(linkProtocolo)}" target="_blank" rel="noopener noreferrer" download><span aria-hidden="true">↓</span> Baixar protocolo validado</a>`
                      : `<span class="ead-presencial-link-indisponivel">Link do PDF ainda não cadastrado</span>`;
                  return `<details class="ead-curso-card" ${index === 0 ? "open" : ""}>
                    <summary class="ead-curso-resumo">
                      <span class="ead-curso-nome">${safe(item.curso || "Curso não informado")}</span>
                      <span class="ead-status ${statusClasse(item)}">${safe(statusTexto(item))}</span>
                    </summary>
                    <div class="ead-curso-dados">${dados}${avisoCaptacaoProducao}</div>
                    <div class="ead-presencial-protocolo-link">${acaoProtocolo}</div>
                  </details>`;
                }).join("");

                detalhes.innerHTML = `
                  <div class="ead-detalhe-cabecalho">
                    <div>
                      <h4 class="ead-detalhe-titulo">${safe(nome)}</h4>
                      <p class="ead-detalhe-endereco">${safe(row.municipio)} - ${safe(row.uf)} · ${safe(endereco)}</p>
                    </div>
                    <span class="ead-status ${ativa ? "ead-status-aprovado" : "ead-status-outro"}">${ativa ? "UNIDADE ATIVA" : "UNIDADE INATIVA"}</span>
                  </div>
                  <div class="ead-detalhe-grade">
                    <div class="ead-detalhe-item"><span class="ead-detalhe-label">Subsede</span><span class="ead-detalhe-valor">${valor(row.subsede)}</span></div>
                    <div class="ead-detalhe-item"><span class="ead-detalhe-label">Situação da unidade</span><span class="ead-detalhe-valor">${valor(row.situacao_unidade || (ativa ? "ATIVA" : "INATIVA"))}</span></div>
                    <div class="ead-detalhe-item"><span class="ead-detalhe-label">CNPJ</span><span class="ead-detalhe-valor">${cnpj}</span></div>
                    <div class="ead-detalhe-item"><span class="ead-detalhe-label">Cursos cadastrados</span><span class="ead-detalhe-valor">${rows.length}</span></div>
                    <div class="ead-detalhe-item"><span class="ead-detalhe-label">Cursos aprovados</span><span class="ead-detalhe-valor">${aprovados}</span></div>
                  </div>
                  <div class="ead-detalhe-secao">
                    <h5>Cursos e validações</h5>
                    <span class="ead-detalhe-contador">${rows.length} registro(s) · ${aprovados} aprovado(s)</span>
                  </div>
                  <div class="ead-curso-lista">
                    ${cursosHtml || `<p style="color:#60758b">Nenhum curso vinculado encontrado para esta unidade.</p>`}
                  </div>
                `;
                detalhes.querySelectorAll("[data-presencial-doc-index]").forEach(botao => {
                  const indice = Number(botao.dataset.presencialDocIndex);
                  const registroDocumento = rows[indice];
                  if (!registroDocumento) return;
                  botao.addEventListener("click", () => presencialBaixarProtocolo(registroDocumento));
                });
                detalhes.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }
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
              `${EAD_RAIO_PROXIMIDADE_KM} km em linha reta. ` +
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
          : `${distancia.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })} km`;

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

      const todos = [];
      let inicio = 0;

      while (true) {
        const fim = inicio + PAGE_SIZE - 1;

        const { data, error } = await sb
          .from(VIEW)
          .select("*")
          .range(inicio, fim);

        if (error) {
          throw new Error(
            `Erro ao consultar a view ${VIEW}: ${error.message}`
          );
        }

        const lote = data || [];

        todos.push(...lote);

        if (lote.length < PAGE_SIZE) {
          break;
        }

        inicio += PAGE_SIZE;
      }

      return todos;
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
        ["ID da vaga", r => r.id_vaga || r.id_registro || r.id],
        ["Empresa", empresaRegistro],
        ["Subsede", r => r.subsede],
        ["Cidade/UF", r => r.cidade_uf || r.cidade],
        ["Curso", cursoRegistro],
        ["Status", statusRegistro],
        ["Solicitado por", solicitanteRegistro],
        ["Angariador", r => r.angariador],
        ["Data da solicitação", dataSolicitacaoRegistro],
        ["Período", r => r.periodo],
        ["Carga horária", r => r.carga_horaria],
        ["CNPJ", r => r.cnpj]
      ];

      const escaparCSV = valor =>
        `"${String(valor ?? "").replace(/"/g, '""')}"`;

      const conteudo = [
        colunas
          .map(([titulo]) => escaparCSV(titulo))
          .join(";"),

        ...lista.map(registro =>
          colunas
            .map(([, obterValor]) => escaparCSV(obterValor(registro)))
            .join(";")
        )
      ].join("\r\n");

      const blob = new Blob(
        ["\uFEFF" + conteudo],
        { type: "text/csv;charset=utf-8;" }
      );

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      link.href = url;
      link.download = "controle-vagas-aprendiz.csv";
      link.style.display = "none";

      document.body.appendChild(link);
      link.click();
      link.remove();

      setTimeout(() => URL.revokeObjectURL(url), 1000);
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

          atualizarPainel();
        });
      }
    }

    /* =====================================================
       CARREGAMENTO INICIAL E ATUALIZAÇÃO
    ===================================================== */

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
        (currentProfile?.role === "supervisor" ? moduloPermitido("metas_aprendiz") : Boolean(currentUser));
      section.hidden = !allowed; nav.hidden = !allowed;
      if (allowed && !metasAprendizInicializado) {
        metasAprendizInicializado = true;
        $("metas-tipo")?.addEventListener("change", carregarMetasAprendiz);
        $("metas-mes")?.addEventListener("change", renderizarMetasAprendiz);
        $("metas-subsede")?.addEventListener("change", () => { metasAtualizarFiltroUnidade(); renderizarMetasAprendiz(); });
        $("metas-unidade")?.addEventListener("change", renderizarMetasAprendiz);
        $("metas-aprendiz-atualizar")?.addEventListener("click", carregarMetasAprendiz);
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
        const subsedes=[...new Set(todos.map(r=>r.subsede).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR")); const sub=$("metas-subsede"); if(sub){const old=sub.value;sub.replaceChildren(new Option("Todas as subsedes",""));subsedes.forEach(s=>sub.add(new Option(s,s)));sub.value=subsedes.includes(old)?old:"";}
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

    function metasAtualizarFiltroUnidade() {
      const tipo = $("metas-tipo")?.value || "Matriz";
      const wrap = $("metas-unidade-wrap"), sel = $("metas-unidade");
      if (!wrap || !sel) return;
      const ehPolo = tipo === "Polos";
      wrap.hidden = !ehPolo;
      if (!ehPolo) { sel.replaceChildren(new Option("Todas as unidades da subsede", "")); return; }
      const subsede = $("metas-subsede")?.value || "";
      const unidades = [...new Set(metasAprendizRegistros.filter(r => !subsede || r.subsede === subsede).map(r => r.local_atendimento).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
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
        metasRegistroNaSubsede(r, subsede, tipo) &&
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
          metasRegistroNaSubsede(r, subsede, tipo) &&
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

      metasDesenharGrafico(
        "metas-grafico-faturamento",
        "faturamento",
        historico.map(x => x.m),
        [{ label: "Faturado", data: historico.map(x => x.f) }, { label: "Meta", data: historico.map(x => x.mf) }],
        true
      );
      metasDesenharGrafico(
        "metas-grafico-jovens",
        "jovens",
        historico.map(x => x.m),
        [{ label: "Jovens", data: historico.map(x => x.j) }, { label: "Meta", data: historico.map(x => x.mj) }],
        false
      );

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
    const METAS_ESTAGIO_TABELA = "metas_estagio";

    function configurarAcessoMetasEstagio() {
      const section = $("metas-estagio-section");
      const nav = $("metas-estagio-nav-link");
      if (!section || !nav) return;
      const allowed = currentProfile?.role === "admin" ||
        (currentProfile?.role === "supervisor" ? moduloPermitido("metas_estagio") : Boolean(currentUser));
      section.hidden = !allowed;
      nav.hidden = !allowed;
      if (!allowed || metasEstagioInicializado) return;
      metasEstagioInicializado = true;
      $("estagio-mes")?.addEventListener("change", renderizarMetasEstagio);
      $("estagio-unidade")?.addEventListener("change", renderizarMetasEstagio);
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
        const unidades=[...new Set(metasEstagioRegistros.map(r=>String(r.unidade||"").trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
        const unSel=$("estagio-unidade"), unAnterior=unSel?.value;
        if(unSel){
          unSel.replaceChildren(new Option("Todas as unidades",""));
          unidades.forEach(u=>unSel.add(new Option(u,u)));
          unSel.value=unidades.includes(unAnterior)?unAnterior:"";
        }
        renderizarMetasEstagio();
        estagioMensagem(metasEstagioRegistros.length
          ? `${metasEstagioRegistros.length.toLocaleString("pt-BR")} registros de fechamento mensal carregados. O painel seleciona automaticamente a última data disponível de cada mês.`
          : "Nenhum registro encontrado em public.metas_estagio. Confira os dados e a política SELECT (RLS).",!metasEstagioRegistros.length);
      } catch(e) {
        if (cargaId !== metasEstagioCargaId) return;
        console.error("Metas Estágio:",e);
        estagioMensagem("Falha ao consultar metas_estagio: "+(e.message||"erro desconhecido")+". Confira a tabela e a política SELECT (RLS).",true);
      } finally {if(btn)btn.disabled=false;}
    }
    function renderizarMetasEstagio() {
      const mes=$("estagio-mes")?.value||"", unidade=$("estagio-unidade")?.value||"";
      const doMes=metasEstagioRegistros.filter(r=>String(r.data||"").slice(0,7)===mes);
      const rows=doMes.filter(r=>!unidade||String(r.unidade||"").trim()===unidade);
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
        if(!rows.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=7;td.textContent="Nenhum registro para os filtros selecionados.";tr.appendChild(td);tbody.appendChild(tr);}
        rows.slice().sort((a,b)=>String(a.unidade).localeCompare(String(b.unidade),"pt-BR")).forEach(r=>{
          const tr=document.createElement("tr");
          [r.unidade,estagioDataBR(r.data),estagioMoeda(r.faturado),estagioMoeda(r.meta_faturamento),estagioNumero(r.numero_jovens),estagioNumero(r.meta_numero_jovens),estagioMoeda((Number(r.numero_jovens)||0)>0?(Number(r.faturado)||0)/Number(r.numero_jovens):0)].forEach(v=>{const td=document.createElement("td");td.textContent=v??"—";tr.appendChild(td);});
          tbody.appendChild(tr);
        });
      }
      const meses=[...new Set(metasEstagioRegistros.map(r=>String(r.data).slice(0,7)))].sort();
      const historico=meses.map(m=>{
        const rr=metasEstagioRegistros.filter(r=>String(r.data).slice(0,7)===m&&(!unidade||String(r.unidade||"").trim()===unidade));
        return {m:estagioMesLabel(m),f:sum(rr,"faturado"),mf:sum(rr,"meta_faturamento"),j:sum(rr,"numero_jovens"),mj:sum(rr,"meta_numero_jovens")};
      });
      desenharGraficoEstagio("estagio-grafico-faturamento","f",historico.map(x=>x.m),[{label:"Faturado",data:historico.map(x=>x.f)},{label:"Meta",data:historico.map(x=>x.mf)}],"currency");
      desenharGraficoEstagio("estagio-grafico-jovens","j",historico.map(x=>x.m),[{label:"Jovens",data:historico.map(x=>x.j)},{label:"Meta",data:historico.map(x=>x.mj)}],"number");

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
      const rows=metasEstagioRegistros.filter(r=>String(r.data||"").slice(0,7)===mes&&(!unidade||String(r.unidade||"").trim()===unidade));
      const cols=["unidade","data","faturado","meta_faturamento","numero_jovens","meta_numero_jovens","ticket_medio"];
      const csv=[cols.join(";"),...rows.map(r=>cols.map(k=>`"${String(r[k]??"").replace(/"/g,'""')}"`).join(";"))].join("\r\n");
      const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8;"});
      const url=URL.createObjectURL(blob), a=document.createElement("a");a.href=url;a.download=`metas-estagio-${mes||"dados"}.csv`;a.click();URL.revokeObjectURL(url);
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

      function renderizarMetas(lista) {
        const corpo = el("cc-metas-corpo");
        if (!corpo) return;
        const total = el("cc-metas-total"), aviso = el("cc-metas-aviso");

        // Com "Todos os períodos", considera só o mês mais recente para não somar meses.
        const periodo = periodoSelecionado() ||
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
      const pctLabel = p => p == null ? "Sem histórico para comparar" : `${p > 0 ? "+" : ""}${p.toLocaleString("pt-BR",{maximumFractionDigits:1,minimumFractionDigits:1})}% vs. mês anterior`;

      async function buscarTodos() {
        const conexao = window.sb || sb;
        if (!conexao) throw new Error("Conexão com Supabase não encontrada.");
        const campos = "id,chave_origem,periodo_referencia,empresa,cnpj,consultor,cidade,subsede,regiao,aprendiz,data_inicio,data_fim,tipo_contrato,carga_horaria,cartao_futuro,contribuicao_mensal,contribuicao_unica,contribuicao_adm_folha,ativo_no_mes,origem";
        const todos = [], tamanho = 1000;
        for (let inicio = 0; ; inicio += tamanho) {
          const { data, error } = await conexao.from(TABLE).select(campos).order("periodo_referencia", { ascending: true }).range(inicio, inicio + tamanho - 1);
          if (error) throw error;
          todos.push(...(data || []));
          if (!data || data.length < tamanho) break;
        }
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
        });
        return [...mapa.values()].map(item => ({
          cnpj: item.cnpj,
          empresas: [...item.empresas].sort((a,b)=>a.localeCompare(b,"pt-BR")),
          rotuloEmpresa: [...item.empresas].join(" / ") || "Empresa não identificada"
        })).sort((a,b)=>a.rotuloEmpresa.localeCompare(b.rotuloEmpresa,"pt-BR") || a.cnpj.localeCompare(b.cnpj));
      }

      function renderizarSeletorCnpj() {
        const lista = el("cc-cnpj-lista");
        if (!lista) return;
        const termo = (el("cc-cnpj-busca")?.value || "").toLocaleLowerCase("pt-BR").trim();
        const opcoes = listaCnpjsDisponiveis();
        const visiveis = opcoes.filter(item => {
          const texto = `${item.rotuloEmpresa} ${formatarCnpj(item.cnpj)} ${item.cnpj}`.toLocaleLowerCase("pt-BR");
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
              <small>${escape(formatarCnpj(item.cnpj))}</small>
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
            (!empresa || [r.empresa,r.cnpj,formatarCnpj(r.cnpj),r.aprendiz,r.consultor].some(v=>txt(v).toLocaleLowerCase("pt-BR").includes(empresa))) &&
            (!status || String(ativo(r))===status) &&
            (!cnpjsSelecionados.size || cnpjsSelecionados.has(cnpj));
        });
      }

      function montarFiltros() {
        preencherSelect("cc-filtro-periodo", dados.map(r=>r.periodo_referencia), "Todos os períodos", true);
        preencherSelect("cc-filtro-consultor", dados.map(r=>r.consultor), "Todos os consultores");
        preencherSelect("cc-filtro-subsede", dados.map(r=>r.subsede), "Todas as subsedes");
        preencherSelect("cc-filtro-cidade", dados.map(r=>r.cidade), "Todas as cidades");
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
        const filtrados=lista.filter(r=>!busca || [r.empresa,r.cnpj,formatarCnpj(r.cnpj),r.consultor,r.cidade,r.subsede,r.aprendiz,r.tipo_contrato,r.cartao_futuro].some(v=>txt(v).toLocaleLowerCase("pt-BR").includes(busca)));
        const pagina=Math.max(1,Number(el("cc-pagina")?.value)||1), tamanho=50, totalPaginas=Math.max(1,Math.ceil(filtrados.length/tamanho)), p=Math.min(pagina,totalPaginas);
        if(el("cc-pagina")) el("cc-pagina").value=String(p);
        const inicio=(p-1)*tamanho, paginaDados=filtrados.slice(inicio,inicio+tamanho);
        corpo.innerHTML=paginaDados.length?paginaDados.map(r=>`<tr><td>${escape(periodoLabel(periodoKey(r.periodo_referencia)))}</td><td>${escape(r.consultor||"—")}</td><td>${escape(r.subsede||"—")}</td><td>${escape(r.empresa||"—")}</td><td>${escape(formatarCnpj(r.cnpj))}</td><td>${escape(r.aprendiz||"—")}</td><td>${escape(r.cidade||"—")}</td><td>${escape(r.tipo_contrato||"—")}</td><td>${classificarCartaoFuturo(r.cartao_futuro)==="com"?"Com Cartão Futuro":"Sem Cartão Futuro"}</td><td>${ativo(r)?"Ativo":"Inativo"}</td><td>${moeda(r.contribuicao_mensal)}</td></tr>`).join(""):`<tr><td colspan="11">Nenhum contrato encontrado com os filtros selecionados.</td></tr>`;
        if(el("cc-contador")) el("cc-contador").textContent=filtrados.length?`Exibindo ${inicio+1}–${Math.min(inicio+tamanho,filtrados.length)} de ${inteiro(filtrados.length)} contratos · Página ${p} de ${totalPaginas}`:"Nenhum contrato encontrado.";
        if(el("cc-anterior")) el("cc-anterior").disabled=p<=1;
        if(el("cc-proxima")) el("cc-proxima").disabled=p>=totalPaginas;
      }
      function renderizar() { const lista=filtros(); atualizarKpis(lista); renderizarMetas(lista); atualizarGraficos(lista); if(el("cc-pagina"))el("cc-pagina").value="1"; atualizarTabela(lista); }
      function mensagem(texto,tipo="info"){const m=el("cc-mensagem");if(m){m.textContent=texto;m.dataset.tipo=tipo;}}
      async function carregar() {
        if(carregando) return; carregando=true; const botao=el("cc-atualizar"); if(botao)botao.disabled=true; mensagem("Carregando contratos do Supabase…");
        try {
          metasErro = "";
          const [novos, metasLidas] = await Promise.all([
            buscarTodos(),
            buscarMetasSubsede().catch(e => { console.warn("Metas da subsede:", e); metasErro = e.message || "erro desconhecido"; return []; })
          ]);
          dados=novos; metasSubsede=metasLidas; montarFiltros(); renderizar(); resumoInicioCarteira(); mensagem(`${inteiro(dados.length)} contratos carregados. Mês mais recente selecionado automaticamente; os gráficos históricos mostram todos os períodos disponíveis.`,"success"); }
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
          const sel=el("cc-filtro-periodo");
          if(sel){const vals=[...sel.options].map(o=>o.value).filter(Boolean);sel.value=vals.sort((a,b)=>periodoKey(a).localeCompare(periodoKey(b))).at(-1)||"";}
          renderizarSeletorCnpj(); renderizar();
        });
        el("cc-anterior")?.addEventListener("click",()=>{if(el("cc-pagina"))el("cc-pagina").value=String(Math.max(1,Number(el("cc-pagina").value)-1));atualizarTabela(filtros());});
        el("cc-proxima")?.addEventListener("click",()=>{if(el("cc-pagina"))el("cc-pagina").value=String((Number(el("cc-pagina").value)||1)+1);atualizarTabela(filtros());});
        el("cc-exportar")?.addEventListener("click",()=>{
          const lista=filtros();
          const headers=["Período","Consultor","Subsede","Empresa","CNPJ","Aprendiz","Cidade","Tipo de contrato","Cartão Futuro","Ativo","Contribuição mensal"];
          const escapar=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
          const linhas=lista.map(r=>[periodoKey(r.periodo_referencia),r.consultor,r.subsede,r.empresa,formatarCnpj(r.cnpj),r.aprendiz,r.cidade,r.tipo_contrato,classificarCartaoFuturo(r.cartao_futuro)==="com"?"Com Cartão Futuro":"Sem Cartão Futuro",ativo(r)?"Ativo":"Inativo",r.contribuicao_mensal].map(escapar).join(";"));
          const blob=new Blob(["\uFEFF"+[headers.join(";"),...linhas].join("\r\n")],{type:"text/csv;charset=utf-8;"});
          const url=URL.createObjectURL(blob),a=document.createElement("a");
          a.href=url;a.download="carteira-consultores.csv";a.click();
          setTimeout(()=>URL.revokeObjectURL(url),1000);
        });
      }
      // Chamado pelo portal somente quando o usuário tem acesso ao módulo.
      // A visibilidade da seção é decidida em aplicarAcessoVagasAprendiz().
      window.inicializarCarteiraConsultores=function(){
        if(!(window.sb||sb))return;
        if(!inicializado){configurarEventos();inicializado=true;carregar();}
      };
    })();

    // ==================================================
    // GERAÇÃO DE LEADS — empresas com cota de Jovem Aprendiz
    // Tabelas: leads, consultores, municipio_subsede (ver leads.sql)
    // Integração: Edge Function "leads-pipedrive"
    // Quem vê: admin; supervisor com o módulo "leads" (só as subsedes dele);
    //          consultor ligado a um login (só os leads dele, leitura).
    // ==================================================
    (() => {
      const el = id => document.getElementById(id);
      const POR_PAGINA = 50;
      const LOTE_PIPEDRIVE = 20;
      const STATUS = {
        novo: "Novo", ja_cliente: "Já é cliente", ja_no_pipedrive: "Já no Pipedrive",
        enviado: "Enviado", descartado: "Descartado", erro: "Erro"
      };
      let leads = [], consultores = [], municipios = new Map();
      let inicializado = false, modo = "", pagina = 1, carregando = false;
      const selecionados = new Set();
      let previa = null;

      const ehAdmin = () => currentProfile?.role === "admin";
      const ehSupervisorLeads = () => currentProfile?.role === "supervisor" && moduloPermitido("leads");
      const podeGerenciar = () => modo === "admin" || modo === "supervisor";
      const soNumeros = v => String(v ?? "").replace(/\D/g, "");
      const cnpjFmt = v => {
        const d = soNumeros(v);
        return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : String(v ?? "");
      };
      const num = v => Number(v || 0).toLocaleString("pt-BR");
      const chaveMunicipio = (m, uf) => `${normalize(m)}|${String(uf || "").trim().toUpperCase()}`;
      const nomeConsultor = id => consultores.find(c => c.id === id)?.nome || "";

      function mensagem(texto, tipo = "info") {
        const m = el("leads-mensagem");
        if (!m) return;
        m.textContent = texto;
        m.dataset.tipo = tipo;
      }

      // ------------------------------------------------ acesso
      async function configurarAcessoLeads() {
        const section = el("leads-section"), nav = el("leads-nav-link");
        if (!section || !nav) return;
        modo = ehAdmin() ? "admin" : ehSupervisorLeads() ? "supervisor" : "";
        if (!modo && currentUser) {
          // Consultor com login ligado ao cadastro: vê só os próprios leads.
          const { data } = await sb.from("consultores").select("id").eq("user_id", currentUser.id).limit(1);
          if (data?.length) modo = "consultor";
        }
        section.hidden = !modo;
        nav.hidden = !modo;
        if (!modo) return;
        if (el("leads-importar-label")) el("leads-importar-label").hidden = !podeGerenciar();
        if (el("leads-econodata-abrir")) el("leads-econodata-abrir").hidden = !podeGerenciar();
        if (el("leads-acoes")) el("leads-acoes").hidden = !podeGerenciar();
        if (el("leads-consultores-painel")) el("leads-consultores-painel").hidden = modo !== "admin";
        if (modo === "consultor" && el("leads-descricao")) {
          el("leads-descricao").textContent = "Empresas distribuídas para você. Elas também já estão no seu Pipedrive depois de enviadas.";
        }
        if (!inicializado) {
          inicializado = true;
          configurarEventos();
          carregar();
        }
      }
      window.configurarAcessoLeads = configurarAcessoLeads;

      // ------------------------------------------------ carga
      async function lerTudo(tabela, colunas, ordem) {
        const todos = [];
        for (let inicio = 0; ; inicio += 1000) {
          let q = sb.from(tabela).select(colunas).range(inicio, inicio + 999);
          if (ordem) q = q.order(ordem, { ascending: false });
          const { data, error } = await q;
          if (error) throw error;
          todos.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        return todos;
      }

      async function carregar(manterMensagem = false) {
        if (carregando) return;
        carregando = true;
        if (!manterMensagem) mensagem("Carregando leads…");
        try {
          const [c, m, l] = await Promise.all([
            lerTudo("consultores", "*", null),
            lerTudo("municipio_subsede", "municipio, uf, subsede", null),
            lerTudo("leads", "*", "created_at")
          ]);
          consultores = c.sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"));
          municipios = new Map(m.map(r => [chaveMunicipio(r.municipio, r.uf), subsedePadrao(r.subsede)]));
          leads = l;
          [...selecionados].forEach(id => { if (!leads.some(x => x.id === id)) selecionados.delete(id); });
          montarFiltros();
          renderizar();
          if (modo === "admin") renderizarConsultores();
          resumoInicioLeads();
          if (!manterMensagem) mensagem(`${num(leads.length)} leads carregados.`, "success");
        } catch (error) {
          console.error("Leads:", error);
          const texto = /relation .*leads|does not exist|schema cache/i.test(error?.message || "")
            ? "As tabelas de leads ainda não existem. Rode o arquivo leads.sql no SQL Editor do Supabase."
            : friendlyError(error);
          mensagem(texto, "error");
        } finally {
          carregando = false;
        }
      }

      function resumoInicioLeads() {
        const novos = leads.filter(l => l.status === "novo");
        const erros = leads.filter(l => l.status === "erro").length;
        const semConsultor = novos.filter(l => !l.consultor_id).length;
        const alertas = [];
        if (erros) alertas.push({ nivel: "medio", alvo: "#leads-section", texto: `${erros} lead(s) com erro no envio ao Pipedrive` });
        if (semConsultor && podeGerenciar()) alertas.push({ nivel: "medio", alvo: "#leads-section", texto: `${semConsultor} lead(s) novo(s) sem consultor definido` });
        atualizarResumoInicio("leads", {
          cards: [{
            titulo: modo === "consultor" ? "Meus leads novos" : "Leads novos para enviar", valor: novos.length,
            detalhe: `${num(novos.reduce((s, l) => s + (l.cota_estimada || 0), 0))} vagas de aprendiz estimadas`,
            alvo: "#leads-section", tom: novos.length ? "atencao" : ""
          }],
          alertas
        });
      }

      // ------------------------------------------------ filtros e lista
      function preencherSelect(id, valores, rotuloTodos) {
        const select = el(id);
        if (!select) return;
        const atual = select.value;
        select.replaceChildren(new Option(rotuloTodos, ""));
        valores.forEach(([valor, rotulo]) => select.add(new Option(rotulo, valor)));
        if ([...select.options].some(o => o.value === atual)) select.value = atual;
      }

      function montarFiltros() {
        const subsedes = [...new Set([...leads.map(l => l.subsede), ...consultores.map(c => c.subsede)].filter(Boolean))]
          .sort((a, b) => a.localeCompare(b, "pt-BR"));
        preencherSelect("leads-filtro-subsede", [...subsedes.map(s => [s, s]), ["__sem__", "Sem subsede"]], "Todas as subsedes");
        preencherSelect("leads-filtro-consultor", [...consultores.map(c => [c.id, c.nome]), ["__sem__", "Sem consultor"]], "Todos os consultores");
      }

      function filtrados() {
        const status = el("leads-filtro-status")?.value ?? "abertos";
        const subsede = el("leads-filtro-subsede")?.value || "";
        const consultor = el("leads-filtro-consultor")?.value || "";
        const busca = normalize(el("leads-busca")?.value || "");
        const buscaCnpj = soNumeros(busca);
        return leads.filter(l =>
          (status === "" || (status === "abertos" ? ["novo", "erro"].includes(l.status)
            : status === "parados" ? estaParada(l) : l.status === status)) &&
          (!subsede || (subsede === "__sem__" ? !l.subsede : l.subsede === subsede)) &&
          (!consultor || (consultor === "__sem__" ? !l.consultor_id : l.consultor_id === consultor)) &&
          (!busca || normalize([l.razao_social, l.nome_fantasia, l.municipio, l.contato_nome, l.email].join(" ")).includes(busca) ||
            (buscaCnpj.length >= 4 && l.cnpj.includes(buscaCnpj)))
        ).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || String(a.razao_social).localeCompare(String(b.razao_social), "pt-BR"));
      }

      // Quem é o dono da empresa no Pipedrive: mostra o consultor do portal
      // (com a subsede) quando o usuário do Pipedrive é de um consultor cadastrado.
      const TIPOS_ATIVIDADE = { call: "Ligação", meeting: "Reunião", email: "E-mail", task: "Tarefa", deadline: "Prazo", lunch: "Almoço" };
      const DIAS_PARADA = 90;

      function textoAtividade(a) {
        if (!a) return "";
        const data = a.data ? a.data.split("-").reverse().join("/") : "sem data";
        const tipo = TIPOS_ATIVIDADE[a.tipo] || a.tipo || "Atividade";
        return `${tipo} · ${data}${a.assunto ? ` · “${a.assunto}”` : ""}${a.responsavel ? ` (${a.responsavel})` : ""}`;
      }

      function diasDesde(dataIso) {
        if (!dataIso) return null;
        const d = new Date(`${dataIso}T12:00:00`);
        return Number.isNaN(d.getTime()) ? null : Math.floor((Date.now() - d.getTime()) / 864e5);
      }

      function estaParada(l) {
        if (l.status !== "ja_no_pipedrive" || !l.pipedrive_info || l.pipedrive_info.proxima) return false;
        const dias = diasDesde(l.pipedrive_info.ultima?.data);
        return dias == null || dias > DIAS_PARADA;
      }

      // Dono da empresa no Pipedrive (mostrado como o consultor do portal, com a
      // subsede, quando o usuário do Pipedrive é de um consultor cadastrado),
      // última atividade feita e próxima agendada.
      function donoPipedrive(l) {
        if (!l.pipedrive_dono_id && !l.pipedrive_dono_nome && !l.pipedrive_info) return "";
        const c = consultores.find(x => Number(x.pipedrive_user_id) === Number(l.pipedrive_dono_id));
        const nome = c ? c.nome : (l.pipedrive_dono_nome || (l.pipedrive_dono_id ? `usuário ${l.pipedrive_dono_id}` : ""));
        const partes = [];
        if (nome) {
          partes.push(`<small class="leads-dono">Dono no Pipedrive: <strong>${escaparHTML(nome)}</strong>${c ? " · " + escaparHTML(c.subsede) : ""}${c && c.id === l.consultor_id ? " (o mesmo consultor)" : ""}</small>`);
        }
        const info = l.pipedrive_info || {};
        if (l.status === "ja_no_pipedrive") {
          const dias = diasDesde(info.ultima?.data);
          partes.push(info.ultima
            ? `<small class="leads-atividade">Última atividade: ${escaparHTML(textoAtividade(info.ultima))}${dias != null ? ` · há ${dias} dia(s)` : ""}</small>`
            : '<small class="leads-atividade">Nenhuma atividade concluída no Pipedrive</small>');
          if (info.proxima) partes.push(`<small class="leads-atividade">Próxima: ${escaparHTML(textoAtividade(info.proxima))}</small>`);
          if (!info.proxima && (dias == null || dias > DIAS_PARADA) && l.pipedrive_info) {
            partes.push(`<small class="leads-parada">Parada${dias != null ? ` há ${dias} dias` : ""}: pode ser reabordada</small>`);
          }
        }
        return partes.join("");
      }

      function seloStatus(l) {
        const titulo = escaparHTML(l.erro || l.motivo || "");
        return `<span class="leads-status leads-status-${escaparHTML(l.status)}" title="${titulo}">${escaparHTML(STATUS[l.status] || l.status)}</span>` +
          (l.status === "erro" && l.erro ? `<small class="leads-erro">${escaparHTML(l.erro)}</small>` : "") +
          (l.status === "descartado" && l.motivo ? `<small>${escaparHTML(l.motivo)}</small>` : "") +
          (["ja_no_pipedrive", "enviado"].includes(l.status) ? donoPipedrive(l) : "");
      }

      function seletorConsultor(l) {
        const daSubsede = consultores.filter(c => c.ativo && (!l.subsede || c.subsede === l.subsede));
        const opcoes = daSubsede.some(c => c.id === l.consultor_id) || !l.consultor_id
          ? daSubsede
          : [...daSubsede, ...consultores.filter(c => c.id === l.consultor_id)];
        if (!podeGerenciar() || l.status === "enviado") return escaparHTML(nomeConsultor(l.consultor_id) || "—");
        return `<select class="leads-select-consultor" data-lead="${l.id}"><option value="">— sem consultor —</option>${
          opcoes.map(c => `<option value="${c.id}" ${c.id === l.consultor_id ? "selected" : ""}>${escaparHTML(c.nome)}</option>`).join("")
        }</select>`;
      }

      function renderizar() {
        const lista = filtrados();
        const novos = leads.filter(l => l.status === "novo");
        const mesAtual = new Date().toISOString().slice(0, 7);
        el("leads-kpi-novos").textContent = num(novos.length);
        el("leads-kpi-cota").textContent = num(novos.reduce((s, l) => s + (l.cota_estimada || 0), 0));
        el("leads-kpi-enviados").textContent = num(leads.filter(l => l.status === "enviado").length);
        el("leads-kpi-enviados-mes").textContent = `${num(leads.filter(l => l.status === "enviado" && String(l.enviado_em || "").startsWith(mesAtual)).length)} neste mês`;
        el("leads-kpi-existentes").textContent = num(leads.filter(l => ["ja_cliente", "ja_no_pipedrive"].includes(l.status)).length);

        const totalPaginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
        pagina = Math.min(Math.max(1, pagina), totalPaginas);
        const inicio = (pagina - 1) * POR_PAGINA;
        const paginaLeads = lista.slice(inicio, inicio + POR_PAGINA);
        const corpo = el("leads-corpo");
        corpo.innerHTML = paginaLeads.length ? paginaLeads.map(l => `
          <tr class="${selecionados.has(l.id) ? "is-selecionado" : ""}">
            <td class="leads-col-check">${podeGerenciar() ? `<input type="checkbox" class="leads-check" data-lead="${l.id}" ${selecionados.has(l.id) ? "checked" : ""} aria-label="Selecionar">` : ""}</td>
            <td><strong>${escaparHTML(l.nome_fantasia || l.razao_social || "—")}</strong><small>${escaparHTML(cnpjFmt(l.cnpj))}${l.nome_fantasia && l.razao_social ? " · " + escaparHTML(l.razao_social) : ""}</small>${l.cnae ? `<small>${escaparHTML(l.cnae)}</small>` : ""}</td>
            <td>${escaparHTML(l.municipio || "—")}${l.uf ? " / " + escaparHTML(l.uf) : ""}</td>
            <td>${escaparHTML(l.subsede || "Sem subsede")}</td>
            <td>${seletorConsultor(l)}</td>
            <td>${l.funcionarios != null ? num(l.funcionarios) : "—"}</td>
            <td><strong>${l.cota_estimada != null ? num(l.cota_estimada) : "—"}</strong></td>
            <td><span class="leads-score ${l.score >= 70 ? "alto" : l.score >= 40 ? "medio" : "baixo"}">${l.score ?? "—"}</span></td>
            <td>${l.contato_nome ? escaparHTML(l.contato_nome) : '<span class="leads-sem-rh">Sem contato de RH</span>'}${l.contato_cargo ? `<small>${escaparHTML(l.contato_cargo)}</small>` : ""}${l.email ? `<small>${escaparHTML(l.email)}</small>` : ""}${l.telefone ? `<small>${escaparHTML(l.telefone)}</small>` : ""}</td>
            <td>${seloStatus(l)}</td>
          </tr>`).join("") : `<tr><td colspan="10">${leads.length ? "Nenhum lead para os filtros selecionados." : "Nenhum lead ainda. Importe a planilha do Econodata para começar."}</td></tr>`;

        el("leads-paginacao-info").textContent = lista.length
          ? `Exibindo ${num(inicio + 1)}–${num(Math.min(inicio + POR_PAGINA, lista.length))} de ${num(lista.length)} · Página ${pagina} de ${totalPaginas}` : "";
        el("leads-anterior").disabled = pagina <= 1;
        el("leads-proxima").disabled = pagina >= totalPaginas;
        const marcarPagina = el("leads-marcar-pagina");
        if (marcarPagina) {
          marcarPagina.hidden = !podeGerenciar();
          marcarPagina.checked = paginaLeads.length > 0 && paginaLeads.every(l => selecionados.has(l.id));
        }
        atualizarSelecao();
      }

      function atualizarSelecao() {
        const escolhidos = leads.filter(l => selecionados.has(l.id));
        const info = el("leads-selecao-info");
        if (info) {
          info.textContent = escolhidos.length
            ? `${num(escolhidos.length)} selecionado(s) · ${num(escolhidos.reduce((s, l) => s + (l.cota_estimada || 0), 0))} vagas estimadas`
            : "Nenhum lead selecionado";
        }
        ["leads-conferir", "leads-enviar", "leads-descartar", "leads-reabrir"].forEach(id => { if (el(id)) el(id).disabled = !escolhidos.length; });
      }

      // ------------------------------------------------ ações
      async function registrar(ids, acao, detalhe) {
        const linhas = ids.map(lead_id => ({ lead_id, acao, detalhe, usuario: currentUser.id }));
        await sb.from("leads_log").insert(linhas);
      }

      async function chamarPipedrive(acao, idsAuto = null) {
        const ids = idsAuto || [...selecionados];
        if (!ids.length) return;
        if (acao === "enviar") {
          const enviaveis = leads.filter(l => selecionados.has(l.id) && ["novo", "erro"].includes(l.status));
          const semConsultor = enviaveis.filter(l => !l.consultor_id).length;
          if (!enviaveis.length) { mensagem("Nenhum dos leads selecionados está como Novo ou com Erro.", "error"); return; }
          const ok = window.confirm(`Enviar ${enviaveis.length} lead(s) ao Pipedrive?` +
            (semConsultor ? `\n\n${semConsultor} estão sem consultor e vão ficar com erro.` : ""));
          if (!ok) return;
        }
        const botao = el(acao === "enviar" ? "leads-enviar" : "leads-conferir");
        const automatico = Boolean(idsAuto);
        setLoading(botao, true, acao === "enviar" ? "Enviando…" : "Conferindo…");
        const contagem = {};
        try {
          for (let i = 0; i < ids.length; i += LOTE_PIPEDRIVE) {
            mensagem(`${acao === "enviar" ? "Enviando" : "Conferindo"} ${Math.min(i + LOTE_PIPEDRIVE, ids.length)} de ${ids.length}…`);
            const { data, error } = await sb.functions.invoke("leads-pipedrive", {
              body: { action: acao, ids: ids.slice(i, i + LOTE_PIPEDRIVE) }
            });
            if (error) {
              let detalhe = error.message;
              try { detalhe = (await error.context?.json())?.error || detalhe; } catch (_) { /* resposta sem JSON */ }
              throw new Error(detalhe);
            }
            if (data?.error) throw new Error(data.error);
            (data?.resultados || []).forEach(r => { contagem[r.resultado] = (contagem[r.resultado] || 0) + 1; });
          }
          const nomes = { enviado: "enviados", ja_no_pipedrive: "já estavam no Pipedrive (veja o dono na coluna Situação)", nao_encontrado: "não estão no Pipedrive (podem ser enviados)", erro: "com erro", ignorado: "ignorados" };
          mensagem((automatico ? "Conferência automática no Pipedrive: " : "") +
            (Object.entries(contagem).map(([k, v]) => `${v} ${nomes[k] || k}`).join(" · ") || "Concluído."), contagem.erro ? "error" : "success");
          if (!automatico) selecionados.clear();
        } catch (error) {
          mensagem(/Failed to send|not found|404/i.test(error.message)
            ? "A função leads-pipedrive ainda não foi publicada no Supabase. Veja o passo a passo da instalação."
            : `Não foi possível concluir: ${error.message}`, "error");
        } finally {
          setLoading(botao, false);
          await carregar(true);
        }
      }

      async function mudarStatus(novo) {
        const alvo = leads.filter(l => selecionados.has(l.id) && (novo === "descartado" ? l.status !== "enviado" : ["descartado", "erro", "ja_no_pipedrive", "ja_cliente"].includes(l.status)));
        if (!alvo.length) { mensagem(novo === "descartado" ? "Leads enviados não podem ser descartados." : "Selecione leads descartados, com erro ou já existentes para reabrir.", "error"); return; }
        const ids = alvo.map(l => l.id);
        const { error } = await sb.from("leads").update({
          status: novo, motivo: novo === "descartado" ? "Descartado manualmente" : null, erro: null
        }).in("id", ids);
        if (error) { mensagem(friendlyError(error), "error"); return; }
        await registrar(ids, novo === "descartado" ? "descartado" : "reaberto", null);
        selecionados.clear();
        mensagem(`${ids.length} lead(s) ${novo === "descartado" ? "descartado(s)" : "reaberto(s)"}.`, "success");
        await carregar(true);
      }

      async function trocarConsultor(leadId, consultorId) {
        const { error } = await sb.from("leads").update({ consultor_id: consultorId || null }).eq("id", leadId);
        if (error) { mensagem(friendlyError(error), "error"); return; }
        const lead = leads.find(l => l.id === leadId);
        if (lead) lead.consultor_id = consultorId || null;
        await registrar([leadId], "consultor", nomeConsultor(consultorId) || "sem consultor");
        mensagem(`Consultor atualizado: ${nomeConsultor(consultorId) || "sem consultor"}.`, "success");
      }

      // ------------------------------------------------ importação
      const CAMPOS = {
        cnpj: ["cnpj", "cnpjdaempresa"],
        razao_social: ["razaosocial", "nomeempresarial", "razao", "empresa"],
        nome_fantasia: ["nomefantasia", "fantasia"],
        municipio: ["municipio", "cidade", "municipiodaempresa"],
        uf: ["uf", "estado", "siglauf"],
        funcionarios: ["numerodefuncionarios", "quantidadedefuncionarios", "funcionarios", "qtdfuncionarios", "faixadefuncionarios", "numerodeempregados", "empregados", "colaboradores"],
        cnae: ["cnaeprincipal", "descricaocnaeprincipal", "cnae", "atividadeprincipal", "atividade", "segmento"],
        simples: ["optantepelosimples", "opcaopelosimples", "simplesnacional", "simples", "regimetributario"],
        porte: ["porte", "portedaempresa"],
        contato_nome: ["nomedocontato", "contato", "decisor", "nomedecisor", "responsavel", "contatorh"],
        contato_cargo: ["cargodocontato", "cargo", "cargodecisor"],
        email: ["emaildocontato", "email", "emailcorporativo", "emails"],
        telefone: ["telefonedocontato", "telefone", "telefones", "telefoneprincipal", "fone", "celular"]
      };
      const chaveCabecalho = v => normalize(v).replace(/[^a-z0-9]/g, "");

      function mapearColunas(cabecalhos) {
        const chaves = cabecalhos.map(chaveCabecalho);
        const usados = new Set(), mapa = {};
        Object.entries(CAMPOS).forEach(([campo, apelidos]) => {
          let i = -1;
          for (const a of apelidos) { i = chaves.findIndex((k, idx) => !usados.has(idx) && k === a); if (i >= 0) break; }
          if (i < 0) for (const a of apelidos) { if (a.length < 5) continue; i = chaves.findIndex((k, idx) => !usados.has(idx) && k.includes(a)); if (i >= 0) break; }
          if (i >= 0) { mapa[campo] = cabecalhos[i]; usados.add(i); }
        });
        return mapa;
      }

      function lerCsv(texto) {
        texto = texto.replace(/^﻿/, "");
        const primeira = texto.split(/\r?\n/)[0] || "";
        const delim = [";", ",", "\t"].sort((a, b) => primeira.split(b).length - primeira.split(a).length)[0];
        const linhas = []; let linha = [], campo = "", aspas = false;
        for (let i = 0; i < texto.length; i++) {
          const c = texto[i];
          if (aspas) {
            if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
            else if (c === '"') aspas = false;
            else campo += c;
          } else if (c === '"') aspas = true;
          else if (c === delim) { linha.push(campo); campo = ""; }
          else if (c === "\n" || c === "\r") {
            if (c === "\r" && texto[i + 1] === "\n") i++;
            linha.push(campo); campo = "";
            if (linha.some(v => v.trim() !== "")) linhas.push(linha);
            linha = [];
          } else campo += c;
        }
        linha.push(campo);
        if (linha.some(v => v.trim() !== "")) linhas.push(linha);
        const [cab = [], ...resto] = linhas;
        const cabecalhos = cab.map(h => h.trim());
        return { cabecalhos, linhas: resto.map(l => Object.fromEntries(cabecalhos.map((h, i) => [h, (l[i] ?? "").trim()]))) };
      }

      function carregarSheetJs() {
        if (window.XLSX) return Promise.resolve(window.XLSX);
        return new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
          s.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error("Leitor de Excel indisponível."));
          s.onerror = () => reject(new Error("Não foi possível carregar o leitor de Excel. Exporte a planilha como CSV."));
          document.head.appendChild(s);
        });
      }

      async function lerArquivo(arquivo) {
        if (/\.xlsx?$/i.test(arquivo.name)) {
          const XLSX = await carregarSheetJs();
          const wb = XLSX.read(await arquivo.arrayBuffer(), { type: "array" });
          const linhas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: false });
          return { cabecalhos: Object.keys(linhas[0] || {}), linhas: linhas.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim(), String(v).trim()]))) };
        }
        const bytes = await arquivo.arrayBuffer();
        let texto = new TextDecoder("utf-8").decode(bytes);
        if (texto.includes(" ")) texto = new TextDecoder("windows-1252").decode(bytes); // CSV salvo pelo Excel em português
        return lerCsv(texto);
      }

      function numeroFuncionarios(v) {
        const numeros = String(v ?? "").match(/\d[\d.]*/g);
        if (!numeros) return null;
        const n = Number(numeros[0].replace(/\./g, ""));   // em faixas ("100 a 499") usa o menor valor
        return Number.isFinite(n) ? n : null;
      }

      function ehSimples(simples, porte) {
        const s = normalize(simples), p = normalize(porte);
        return ["sim", "s", "optante", "true", "1", "simples nacional", "simples", "mei"].includes(s) ||
          s.startsWith("optante") || /\bmei\b/.test(p);
      }

      function calcularScore(l) {
        if (!l.cota_estimada) return 0;
        let score = Math.min(60, l.cota_estimada * 3);
        if (/\b(rh|recursos humanos|gente|pessoas|pessoal|dp|talent)/.test(normalize(l.contato_cargo))) score += 15;
        else if (l.contato_nome) score += 8;
        if (l.email) score += 10;
        if (l.telefone) score += 5;
        if (l.funcionarios != null) score += 10;
        return Math.min(100, score);
      }

      async function cnpjsDaCarteira() {
        try {
          const linhas = await lerTudo("bi_carteira_consultores", "cnpj", null);
          return new Set(linhas.map(r => soNumeros(r.cnpj)).filter(d => d.length === 14));
        } catch (_) { return new Set(); }
      }

      async function prepararImportacao(arquivo) {
        mensagem(`Lendo ${arquivo.name}…`);
        try {
          await processarLinhas(arquivo.name, await lerArquivo(arquivo));
        } catch (error) {
          console.error("Importação de leads:", error);
          mensagem(`Não foi possível ler a planilha: ${error.message}`, "error");
        } finally {
          el("leads-arquivo").value = "";
        }
      }

      // Recebe as empresas (da planilha ou da API do Econodata) e monta a prévia.
      async function processarLinhas(origem, { cabecalhos, linhas }) {
        {
          const mapa = mapearColunas(cabecalhos);
          if (!mapa.cnpj) throw new Error("Não encontrei a coluna de CNPJ na planilha.");
          const clientes = await cnpjsDaCarteira();
          const existentes = new Set(leads.map(l => l.cnpj));
          const minhasSubsedes = new Set((currentAccess.subsedes || []).map(subsedePadrao));
          const abertosPorConsultor = new Map();
          leads.filter(l => ["novo", "erro"].includes(l.status) && l.consultor_id)
            .forEach(l => abertosPorConsultor.set(l.consultor_id, (abertosPorConsultor.get(l.consultor_id) || 0) + 1));
          const lote = `${new Date().toISOString().slice(0, 16).replace("T", " ")} · ${origem}`.slice(0, 120);
          const resumo = { lidas: linhas.length, invalidos: 0, repetidos: 0, ja_importados: 0, fora: 0 };
          const vistos = new Set(), novos = [];
          const pegar = (r, campo) => mapa[campo] ? String(r[mapa[campo]] ?? "").trim() : "";

          linhas.forEach(r => {
            const cnpj = soNumeros(pegar(r, "cnpj")).padStart(14, "0");
            if (!/^\d{14}$/.test(cnpj) || /^0+$/.test(cnpj)) { resumo.invalidos++; return; }
            if (vistos.has(cnpj)) { resumo.repetidos++; return; }
            vistos.add(cnpj);
            if (existentes.has(cnpj)) { resumo.ja_importados++; return; }

            const municipio = pegar(r, "municipio"), uf = pegar(r, "uf").toUpperCase().slice(0, 2);
            const subsede = municipios.get(chaveMunicipio(municipio, uf)) || null;
            if (modo === "supervisor" && (!subsede || !minhasSubsedes.has(subsede))) { resumo.fora++; return; }
            const funcionarios = numeroFuncionarios(pegar(r, "funcionarios"));
            const lead = {
              cnpj, municipio: municipio || null, uf: uf || null, subsede, lote,
              razao_social: pegar(r, "razao_social") || null,
              nome_fantasia: pegar(r, "nome_fantasia") || null,
              funcionarios,
              cota_estimada: funcionarios == null ? null : funcionarios >= 7 ? Math.ceil(funcionarios * 0.05) : 0,
              cnae: pegar(r, "cnae") || null,
              simples: pegar(r, "simples") || pegar(r, "porte") || null,
              contato_nome: pegar(r, "contato_nome") || null,
              contato_cargo: pegar(r, "contato_cargo") || null,
              email: (pegar(r, "email").split(/[;,\s]+/)[0] || "").toLowerCase() || null,
              telefone: pegar(r, "telefone").split(/[;,/]/)[0].trim() || null,
              status: "novo", motivo: null, consultor_id: null, dados: r
            };
            if (clientes.has(cnpj)) { lead.status = "ja_cliente"; lead.motivo = "Já é cliente (Carteira dos Consultores)"; }
            else if (ehSimples(pegar(r, "simples"), pegar(r, "porte"))) { lead.status = "descartado"; lead.motivo = "Simples Nacional/MEI: sem obrigação de cota"; }
            else if (funcionarios != null && funcionarios < 7) { lead.status = "descartado"; lead.motivo = "Menos de 7 funcionários"; }
            else if (funcionarios == null) lead.motivo = "Número de funcionários não informado";
            lead.score = lead.status === "novo" ? calcularScore(lead) : 0;
            novos.push(lead);
          });

          // Distribuição: maior score primeiro, sempre para o consultor ativo
          // da subsede com menos leads abertos (rodízio).
          novos.filter(l => l.status === "novo" && l.subsede).sort((a, b) => b.score - a.score).forEach(l => {
            const daSubsede = consultores.filter(c => c.ativo && c.subsede === l.subsede);
            if (!daSubsede.length) return;
            daSubsede.sort((a, b) => (abertosPorConsultor.get(a.id) || 0) - (abertosPorConsultor.get(b.id) || 0) || a.nome.localeCompare(b.nome, "pt-BR"));
            l.consultor_id = daSubsede[0].id;
            abertosPorConsultor.set(l.consultor_id, (abertosPorConsultor.get(l.consultor_id) || 0) + 1);
          });

          previa = { arquivo: origem, leads: novos, resumo, mapa };
          mostrarPrevia();
          mensagem("");
        }
      }

      // ------------------------------------------------ Econodata (API direta)
      async function econodata(acao, extra = {}) {
        const { data, error } = await sb.functions.invoke("leads-econodata", { body: { action: acao, ...extra } });
        if (error) {
          let detalhe = error.message;
          try { detalhe = (await error.context?.json())?.error || detalhe; } catch (_) { /* sem JSON */ }
          if (/Failed to send|not found|404/i.test(detalhe)) detalhe = "a função leads-econodata ainda não foi publicada no Supabase";
          throw new Error(detalhe);
        }
        if (data?.error) throw new Error(data.error);
        return data;
      }

      function textoSaldo(saldo) {
        if (saldo == null) return "—";
        if (typeof saldo !== "object") return String(saldo);
        const valor = saldo.saldo ?? saldo.tokens ?? saldo.creditos ?? saldo.disponivel ?? saldo.saldoTokens;
        if (valor != null && typeof valor !== "object") return Number(valor).toLocaleString("pt-BR");
        const primeiro = Object.entries(saldo).find(([, v]) => typeof v === "number");
        return primeiro ? `${Number(primeiro[1]).toLocaleString("pt-BR")} (${primeiro[0]})` : "—";
      }

      async function abrirEconodata() {
        const painel = el("leads-econodata");
        painel.hidden = false;
        el("leads-econodata-diagnostico").hidden = modo !== "admin";
        painel.scrollIntoView({ behavior: "smooth", block: "start" });
        const select = el("leads-econodata-pesquisa");
        select.replaceChildren(new Option("Carregando pesquisas…", ""));
        try {
          const [pesq, saldo] = await Promise.all([econodata("pesquisas"), econodata("saldo").catch(() => null)]);
          el("leads-econodata-saldo").textContent = `Saldo: ${textoSaldo(saldo?.saldo)}`;
          const lista = pesq.pesquisas || [];
          select.replaceChildren(new Option(lista.length ? "Escolha uma pesquisa salva…" : "Nenhuma pesquisa salva no Econodata", ""));
          lista.forEach(p => select.add(new Option(p.total != null ? `${p.nome} (${Number(p.total).toLocaleString("pt-BR")})` : p.nome, p.nome)));
          el("leads-econodata-info").textContent = lista.length
            ? "Cada busca consome tokens do Econodata. Use “Contar empresas” antes para saber o tamanho da pesquisa. A prévia mostra tudo antes de gravar."
            : "Salve uma pesquisa na plataforma Econodata (Pesquisas → salvar) e clique em Buscar do Econodata de novo.";
        } catch (error) {
          select.replaceChildren(new Option("Não foi possível carregar", ""));
          el("leads-econodata-info").textContent = `Não foi possível conectar ao Econodata: ${error.message}.`;
        }
      }

      async function contarEconodata() {
        const nome = el("leads-econodata-pesquisa").value;
        if (!nome) { el("leads-econodata-info").textContent = "Escolha uma pesquisa salva."; return; }
        const botao = el("leads-econodata-contar");
        setLoading(botao, true, "Contando…");
        try {
          const { contagem } = await econodata("contar", { nome });
          const total = typeof contagem === "object"
            ? (contagem.total ?? contagem.quantidade ?? contagem.totalEmpresas ?? Object.values(contagem).find(v => typeof v === "number"))
            : contagem;
          el("leads-econodata-info").textContent = total != null
            ? `A pesquisa “${nome}” tem ${Number(total).toLocaleString("pt-BR")} empresa(s). O portal traz até a quantidade máxima escolhida e não importa de novo as que já estão no portal.`
            : `Resposta do Econodata: ${JSON.stringify(contagem)}`;
        } catch (error) {
          el("leads-econodata-info").textContent = `Não foi possível contar: ${error.message}.`;
        } finally {
          setLoading(botao, false);
        }
      }

      // Guarda onde a última busca de cada pesquisa parou, para a próxima
      // continuar dali (sem pagar de novo pelas mesmas empresas).
      const chaveProgresso = nome => `portal-econodata:${currentUser?.id}:${nome}`;
      function lerProgresso(nome) {
        try { return JSON.parse(localStorage.getItem(chaveProgresso(nome)) || "null"); } catch (_) { return null; }
      }
      function salvarProgresso(nome, valor) {
        try { valor ? localStorage.setItem(chaveProgresso(nome), JSON.stringify(valor)) : localStorage.removeItem(chaveProgresso(nome)); } catch (_) { /* navegador sem armazenamento */ }
      }
      function mostrarProgresso() {
        const nome = el("leads-econodata-pesquisa").value;
        const prog = nome ? lerProgresso(nome) : null;
        const reiniciar = el("leads-econodata-reiniciar");
        if (reiniciar) reiniciar.hidden = !prog;
        el("leads-econodata-buscar").textContent = prog?.fim
          ? "Buscar do início"
          : prog ? `Buscar próximas (já trouxe ${Number(prog.trazidas).toLocaleString("pt-BR")})` : "Buscar e ver prévia";
      }

      async function buscarEconodata() {
        const nome = el("leads-econodata-pesquisa").value;
        if (!nome) { el("leads-econodata-info").textContent = "Escolha uma pesquisa salva."; return; }
        const limite = Number(el("leads-econodata-limite").value) || 100;
        const botao = el("leads-econodata-buscar");
        const progresso = lerProgresso(nome);
        const continuar = progresso && !progresso.fim;
        setLoading(botao, true, "Buscando…");
        const linhas = [];
        let cursor = continuar ? progresso.cursor : null;
        const jaTrazidas = continuar ? Number(progresso.trazidas) || 0 : 0;
        try {
          do {
            const tamanho = Math.min(200, limite - linhas.length);
            el("leads-econodata-info").textContent = `Buscando no Econodata… ${linhas.length} de até ${limite}`;
            const pagina = await econodata("buscar", { nome, tamanho, cursor });
            linhas.push(...(pagina.linhas || []));
            cursor = pagina.cursor;
            if (!pagina.linhas?.length) break;
          } while (cursor && linhas.length < limite);
          salvarProgresso(nome, { cursor, trazidas: jaTrazidas + linhas.length, fim: !cursor });
          if (!linhas.length) { el("leads-econodata-info").textContent = "A pesquisa não retornou mais empresas."; return; }
          el("leads-econodata-info").textContent = `${linhas.length} empresa(s) recebidas do Econodata` +
            (jaTrazidas ? ` (da ${jaTrazidas + 1}ª em diante)` : "") +
            (cursor ? ". Na próxima busca, o portal continua de onde parou." : ". Esta pesquisa chegou ao fim.") +
            " Confira a prévia abaixo.";
          await processarLinhas(`Econodata: ${nome}`, { cabecalhos: Object.keys(linhas[0]), linhas });
        } catch (error) {
          el("leads-econodata-info").textContent = `Não foi possível buscar: ${error.message}.` +
            (linhas.length ? ` (${linhas.length} empresas chegaram antes do erro.)` : "");
          if (linhas.length) {
            salvarProgresso(nome, { cursor, trazidas: jaTrazidas + linhas.length, fim: !cursor });
            await processarLinhas(`Econodata: ${nome}`, { cabecalhos: Object.keys(linhas[0]), linhas });
          }
        } finally {
          setLoading(botao, false);
          mostrarProgresso();
        }
      }

      async function diagnosticoEconodata() {
        const nome = el("leads-econodata-pesquisa").value;
        const saida = el("leads-econodata-diagnostico-saida");
        if (!nome) { el("leads-econodata-info").textContent = "Escolha uma pesquisa salva."; return; }
        saida.hidden = false;
        saida.textContent = "Consultando 1 empresa…";
        try {
          const { campos, linha } = await econodata("diagnostico", { nome });
          saida.textContent = "COMO O PORTAL LEU:\n" + JSON.stringify(linha, null, 2) + "\n\nTODOS OS CAMPOS RECEBIDOS:\n" + JSON.stringify(campos, null, 2);
        } catch (error) {
          saida.textContent = `Erro: ${error.message}`;
        }
      }

      function mostrarPrevia() {
        const { leads: novos, resumo, mapa } = previa;
        const conta = st => novos.filter(l => l.status === st).length;
        const novosValidos = novos.filter(l => l.status === "novo");
        const cards = [
          ["Linhas lidas", resumo.lidas],
          ["Leads novos", conta("novo")],
          ["Vagas estimadas", novosValidos.reduce((s, l) => s + (l.cota_estimada || 0), 0)],
          ["Sem subsede", novosValidos.filter(l => !l.subsede).length],
          ["Sem consultor", novosValidos.filter(l => l.subsede && !l.consultor_id).length],
          ["Já são clientes", conta("ja_cliente")],
          ["Descartados", conta("descartado")],
          ["Já importados antes", resumo.ja_importados],
          ["CNPJ inválido ou repetido", resumo.invalidos + resumo.repetidos]
        ];
        if (resumo.fora) cards.push(["Fora das suas subsedes", resumo.fora]);
        el("leads-previa-arquivo").textContent = previa.arquivo;
        el("leads-previa-resumo").innerHTML = cards.map(([r, v]) => `<div><span>${r}</span><strong>${num(v)}</strong></div>`).join("");
        const nomesCampos = { cnpj: "CNPJ", razao_social: "Razão social", nome_fantasia: "Nome fantasia", municipio: "Município", uf: "UF", funcionarios: "Funcionários", cnae: "CNAE", simples: "Simples", porte: "Porte", contato_nome: "Contato", contato_cargo: "Cargo", email: "E-mail", telefone: "Telefone" };
        const achadas = Object.entries(mapa).map(([c, h]) => `${nomesCampos[c]} ← “${h}”`);
        const faltando = Object.keys(nomesCampos).filter(c => !mapa[c]).map(c => nomesCampos[c]);
        el("leads-previa-colunas").innerHTML = `<strong>Colunas reconhecidas:</strong> ${escaparHTML(achadas.join(" · "))}` +
          (faltando.length ? `<br><strong>Não encontradas:</strong> ${escaparHTML(faltando.join(", "))}` : "");
        const amostra = [...novos].sort((a, b) => (b.status === "novo") - (a.status === "novo") || b.score - a.score).slice(0, 30);
        el("leads-previa-corpo").innerHTML = amostra.map(l => `<tr>
          <td><strong>${escaparHTML(l.nome_fantasia || l.razao_social || "—")}</strong><small>${escaparHTML(cnpjFmt(l.cnpj))}</small></td>
          <td>${escaparHTML(l.municipio || "—")}${l.uf ? " / " + escaparHTML(l.uf) : ""}</td>
          <td>${escaparHTML(l.subsede || "Sem subsede")}</td>
          <td>${escaparHTML(nomeConsultor(l.consultor_id) || "—")}</td>
          <td>${l.funcionarios != null ? num(l.funcionarios) : "—"}</td>
          <td>${l.cota_estimada ?? "—"}</td><td>${l.score}</td>
          <td>${seloStatus(l)}</td></tr>`).join("") +
          (novos.length > amostra.length ? `<tr><td colspan="8">… e mais ${num(novos.length - amostra.length)} empresas.</td></tr>` : "");
        el("leads-previa-confirmar").disabled = !novos.length;
        el("leads-previa-confirmar").textContent = `Importar ${num(novos.length)} empresa(s)`;
        el("leads-previa").hidden = false;
        el("leads-previa").scrollIntoView({ behavior: "smooth", block: "start" });
      }

      async function confirmarImportacao() {
        if (!previa?.leads.length) return;
        const botao = el("leads-previa-confirmar");
        setLoading(botao, true, "Importando…");
        try {
          const linhas = previa.leads.map(l => ({ ...l, criado_por: currentUser.id }));
          for (let i = 0; i < linhas.length; i += 500) {
            const { error } = await sb.from("leads").upsert(linhas.slice(i, i + 500), { onConflict: "cnpj", ignoreDuplicates: true });
            if (error) throw error;
          }
          mensagem(`${num(linhas.length)} empresa(s) importada(s) de ${previa.arquivo}.`, "success");
          const novosCnpjs = new Set(linhas.filter(l => l.status === "novo").map(l => l.cnpj));
          previa = null;
          el("leads-previa").hidden = true;
          el("leads-filtro-status").value = "abertos";
          await carregar(true);
          // Confere sozinho no Pipedrive as empresas novas, para já mostrar
          // quais existem lá e com qual consultor.
          const idsNovos = leads.filter(l => novosCnpjs.has(l.cnpj) && l.status === "novo").map(l => l.id);
          if (idsNovos.length) {
            mensagem(`${num(linhas.length)} empresa(s) importada(s). Conferindo no Pipedrive…`);
            await chamarPipedrive("conferir", idsNovos);
          }
        } catch (error) {
          mensagem(`Falha ao importar: ${friendlyError(error)}`, "error");
        } finally {
          setLoading(botao, false);
        }
      }

      // ------------------------------------------------ consultores (admin)
      function subsedesPadrao() {
        return [...new Set([...subsedeMapa.values()].map(v => v.subsede))].sort((a, b) => a.localeCompare(b, "pt-BR"));
      }

      function renderizarConsultores() {
        const select = el("leads-consultor-subsede");
        if (select && !select.options.length) {
          select.add(new Option("Selecione…", ""));
          subsedesPadrao().forEach(s => select.add(new Option(s, s)));
        }
        const abertos = new Map();
        leads.filter(l => ["novo", "erro"].includes(l.status) && l.consultor_id)
          .forEach(l => abertos.set(l.consultor_id, (abertos.get(l.consultor_id) || 0) + 1));
        const opcoesSubsede = atual => subsedesPadrao().map(s => `<option ${s === atual ? "selected" : ""}>${escaparHTML(s)}</option>`).join("");
        el("leads-consultores-corpo").innerHTML = consultores.length ? consultores.map(c => `<tr>
            <td><strong>${escaparHTML(c.nome)}</strong></td>
            <td>${escaparHTML(c.email)}</td>
            <td><select data-consultor-subsede="${c.id}">${opcoesSubsede(c.subsede)}</select></td>
            <td>${c.pipedrive_user_id ? `<span class="leads-status leads-status-enviado">Ligado · ${c.pipedrive_user_id}</span>` : '<span class="leads-status leads-status-erro">Não ligado</span>'}</td>
            <td>${c.user_id ? "Sim" : "—"}</td>
            <td>${num(abertos.get(c.id) || 0)}</td>
            <td><input type="checkbox" data-consultor-ativo="${c.id}" ${c.ativo ? "checked" : ""} aria-label="Ativo"></td>
            <td><button type="button" class="leads-botao-link" data-consultor-excluir="${c.id}">Excluir</button></td>
          </tr>`).join("") : '<tr><td colspan="8">Nenhum consultor cadastrado. Adicione acima para os leads serem distribuídos.</td></tr>';
      }

      // Liga cada consultor ao usuário do Pipedrive e ao login do portal pelo e-mail.
      async function ligarPipedrive() {
        const botao = el("leads-ligar-pipedrive");
        setLoading(botao, true, "Buscando…");
        try {
          const { data, error } = await sb.functions.invoke("leads-pipedrive", { body: { action: "usuarios" } });
          if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error || error.message);
          if (data?.error) throw new Error(data.error);
          const porEmail = new Map((data.usuarios || []).map(u => [String(u.email).toLowerCase(), u]));
          const logins = new Map((adminUsers || []).map(u => [String(u.email || "").toLowerCase(), u.id]));
          let ligados = 0, semPipedrive = [];
          for (const c of consultores) {
            const u = porEmail.get(String(c.email).toLowerCase());
            const campos = {};
            if (u && u.id !== c.pipedrive_user_id) campos.pipedrive_user_id = u.id;
            const login = logins.get(String(c.email).toLowerCase());
            if (login && login !== c.user_id) campos.user_id = login;
            if (!u) semPipedrive.push(c.nome);
            if (Object.keys(campos).length) {
              const { error: e } = await sb.from("consultores").update(campos).eq("id", c.id);
              if (e) throw e;
              if (campos.pipedrive_user_id) ligados++;
            }
          }
          mensagem(`${ligados} consultor(es) ligado(s) ao Pipedrive.` +
            (semPipedrive.length ? ` Sem usuário no Pipedrive com o mesmo e-mail: ${semPipedrive.join(", ")}.` : ""), semPipedrive.length ? "error" : "success");
          await carregar(true);
        } catch (error) {
          mensagem(`Não foi possível buscar os usuários do Pipedrive: ${error.message}`, "error");
        } finally {
          setLoading(botao, false);
        }
      }

      // ------------------------------------------------ eventos
      function configurarEventos() {
        ["leads-filtro-status", "leads-filtro-subsede", "leads-filtro-consultor"].forEach(id =>
          el(id)?.addEventListener("change", () => { pagina = 1; renderizar(); }));
        el("leads-busca")?.addEventListener("input", () => { pagina = 1; renderizar(); });
        el("leads-anterior")?.addEventListener("click", () => { pagina--; renderizar(); });
        el("leads-proxima")?.addEventListener("click", () => { pagina++; renderizar(); });
        el("leads-atualizar")?.addEventListener("click", carregar);
        el("leads-arquivo")?.addEventListener("change", e => { const f = e.target.files?.[0]; if (f) prepararImportacao(f); });
        el("leads-econodata-abrir")?.addEventListener("click", abrirEconodata);
        el("leads-econodata-fechar")?.addEventListener("click", () => { el("leads-econodata").hidden = true; });
        el("leads-econodata-contar")?.addEventListener("click", contarEconodata);
        el("leads-econodata-buscar")?.addEventListener("click", buscarEconodata);
        el("leads-econodata-diagnostico")?.addEventListener("click", diagnosticoEconodata);
        el("leads-econodata-pesquisa")?.addEventListener("change", mostrarProgresso);
        el("leads-econodata-reiniciar")?.addEventListener("click", () => {
          const nome = el("leads-econodata-pesquisa").value;
          if (nome) salvarProgresso(nome, null);
          mostrarProgresso();
          el("leads-econodata-info").textContent = "A próxima busca começa do início da pesquisa.";
        });
        el("leads-previa-cancelar")?.addEventListener("click", () => { previa = null; el("leads-previa").hidden = true; });
        el("leads-previa-confirmar")?.addEventListener("click", confirmarImportacao);
        el("leads-conferir")?.addEventListener("click", () => chamarPipedrive("conferir"));
        el("leads-enviar")?.addEventListener("click", () => chamarPipedrive("enviar"));
        el("leads-descartar")?.addEventListener("click", () => mudarStatus("descartado"));
        el("leads-reabrir")?.addEventListener("click", () => mudarStatus("novo"));
        el("leads-marcar-pagina")?.addEventListener("change", e => {
          const ids = [...el("leads-corpo").querySelectorAll(".leads-check")].map(c => Number(c.dataset.lead));
          ids.forEach(id => e.target.checked ? selecionados.add(id) : selecionados.delete(id));
          renderizar();
        });
        el("leads-corpo")?.addEventListener("change", e => {
          const alvo = e.target;
          if (alvo.classList.contains("leads-check")) {
            const id = Number(alvo.dataset.lead);
            alvo.checked ? selecionados.add(id) : selecionados.delete(id);
            alvo.closest("tr")?.classList.toggle("is-selecionado", alvo.checked);
            atualizarSelecao();
          } else if (alvo.classList.contains("leads-select-consultor")) {
            trocarConsultor(Number(alvo.dataset.lead), alvo.value);
          }
        });
        el("leads-consultor-form")?.addEventListener("submit", async e => {
          e.preventDefault();
          const nome = el("leads-consultor-nome").value.trim();
          const email = el("leads-consultor-email").value.trim().toLowerCase();
          const subsede = el("leads-consultor-subsede").value;
          if (!nome || !email || !subsede) return;
          const login = (adminUsers || []).find(u => String(u.email || "").toLowerCase() === email);
          const { error } = await sb.from("consultores").insert({ nome, email, subsede, user_id: login?.id || null });
          if (error) { mensagem(/duplicate|unique/i.test(error.message) ? "Já existe um consultor com esse e-mail." : friendlyError(error), "error"); return; }
          e.target.reset();
          mensagem(`${nome} adicionado(a). Clique em “Ligar ao Pipedrive pelo e-mail” para ligar ao usuário do Pipedrive.`, "success");
          await carregar(true);
        });
        el("leads-consultores-corpo")?.addEventListener("change", async e => {
          const alvo = e.target;
          const id = alvo.dataset.consultorAtivo || alvo.dataset.consultorSubsede;
          if (!id) return;
          const campos = alvo.dataset.consultorAtivo ? { ativo: alvo.checked } : { subsede: alvo.value };
          const { error } = await sb.from("consultores").update(campos).eq("id", id);
          if (error) mensagem(friendlyError(error), "error");
          else { const c = consultores.find(x => x.id === id); if (c) Object.assign(c, campos); montarFiltros(); }
        });
        el("leads-consultores-corpo")?.addEventListener("click", async e => {
          const id = e.target.dataset?.consultorExcluir;
          if (!id) return;
          const c = consultores.find(x => x.id === id);
          if (!window.confirm(`Excluir ${c?.nome}? Os leads dele ficam sem consultor.`)) return;
          const { error } = await sb.from("consultores").delete().eq("id", id);
          if (error) { mensagem(friendlyError(error), "error"); return; }
          await carregar();
        });
        el("leads-ligar-pipedrive")?.addEventListener("click", ligarPipedrive);
      }
    })();
