-- P&L по разрезу «товар × маркетплейс» за период.
--
-- Параметры (все необязательные, NULL = без фильтра):
--   :from, :to        — период включительно, 'YYYY-MM-DD'
--   :marketplace      — 'ozon' | 'wb'
--   :product_id       — id товара
--
-- Правила периода:
--   * продажи (валовая выручка, себестоимость проданного, штуки) — по sales.sale_date;
--   * возвраты (сторно выручки, сторно себестоимости годных) — по returns.return_date;
--     товар и площадка возврата — из его продажи;
--   * расходы — по expenses.expense_date, независимо от даты продажи (расходы возврата
--     имеют дату возврата). Расходы без sale_id тоже входят — по своим product_id / marketplace.
--
-- Нетто: revenue = gross_revenue − refunds; cogs = cogs_sold − cogs_returned.
-- Брак (restock = 0) сторнирует только выручку: его себестоимость остаётся убытком.
--
-- Главный риск такого запроса — размножение строк: у продажи N партий в fifo_allocations,
-- K возвратов и M строк в expenses, и прямой JOIN sales × allocations × returns × expenses дал бы
-- N×K×M строк и завышенные суммы. Поэтому каждая сторона агрегируется в своём CTE до ключа
-- (sale_id / return_id, затем product_id+marketplace), и только потом агрегаты соединяются 1:1.
--
-- Строки результата не пересекаются по ключу (product_id, marketplace),
-- поэтому итоги по товару, площадке и в целом получаются простым суммированием строк.

WITH
-- 1. Себестоимость каждой продажи: одна строка на sale_id.
sale_cogs AS (
  SELECT a.sale_id,
         SUM(a.qty * a.unit_cost) AS cogs
  FROM fifo_allocations a
  GROUP BY a.sale_id
),

-- 2. Продажи периода, свёрнутые до товара × площадки. JOIN с sale_cogs 1:1 по sale_id.
period_sales AS (
  SELECT s.product_id,
         s.marketplace,
         COUNT(*)                    AS sales_count,
         SUM(s.qty)                  AS units_sold,
         SUM(s.revenue)              AS gross_revenue,   -- сумма строки, не qty × unit_price (округление)
         SUM(COALESCE(c.cogs, 0))    AS cogs_sold
  FROM sales s
  LEFT JOIN sale_cogs c ON c.sale_id = s.id
  WHERE (:from IS NULL OR s.sale_date >= :from)
    AND (:to   IS NULL OR s.sale_date <= :to)
    AND (:marketplace IS NULL OR s.marketplace = :marketplace)
    AND (:product_id  IS NULL OR s.product_id  = :product_id)
  GROUP BY s.product_id, s.marketplace
),

-- 3. Сторно себестоимости каждого возврата: одна строка на return_id.
--    Возвратные слои есть только у годных возвратов, поэтому у брака здесь строки нет (= 0).
return_cogs AS (
  SELECT l.return_id,
         SUM(l.qty * l.unit_cost) AS cogs
  FROM fifo_return_layers l
  GROUP BY l.return_id
),

-- 4. Возвраты периода, свёрнутые до товара × площадки их продажи. JOIN с return_cogs 1:1 по return_id,
--    с sales — N:1 (у возврата ровно одна продажа), поэтому строки не размножаются.
period_returns AS (
  SELECT s.product_id,
         s.marketplace,
         COUNT(*)                    AS returns_count,
         SUM(rt.qty)                 AS returned_units,
         SUM(rt.refund)              AS refunds,
         SUM(COALESCE(rc.cogs, 0))   AS cogs_returned
  FROM returns rt
  JOIN sales s ON s.id = rt.sale_id
  LEFT JOIN return_cogs rc ON rc.return_id = rt.id
  WHERE (:from IS NULL OR rt.return_date >= :from)
    AND (:to   IS NULL OR rt.return_date <= :to)
    AND (:marketplace IS NULL OR s.marketplace = :marketplace)
    AND (:product_id  IS NULL OR s.product_id  = :product_id)
  GROUP BY s.product_id, s.marketplace
),

-- 5. Расходы периода по категориям, свёрнутые до товара × площадки.
--    Для привязанного к продаже расхода товар и площадка берутся из продажи (источник истины),
--    для непривязанного — из полей самого расхода.
expense_rows AS (
  SELECT e.category,
         e.amount,
         COALESCE(s.product_id,  e.product_id)  AS product_id,
         COALESCE(s.marketplace, e.marketplace) AS marketplace
  FROM expenses e
  LEFT JOIN sales s ON s.id = e.sale_id
  WHERE (:from IS NULL OR e.expense_date >= :from)
    AND (:to   IS NULL OR e.expense_date <= :to)
),
period_expenses AS (
  SELECT product_id,
         marketplace,
         SUM(CASE WHEN category = 'commission'  THEN amount ELSE 0 END) AS commission,
         SUM(CASE WHEN category = 'logistics'   THEN amount ELSE 0 END) AS logistics,
         SUM(CASE WHEN category = 'advertising' THEN amount ELSE 0 END) AS advertising,
         SUM(CASE WHEN category = 'other'       THEN amount ELSE 0 END) AS other
  FROM expense_rows
  WHERE (:marketplace IS NULL OR marketplace = :marketplace)
    AND (:product_id  IS NULL OR product_id  = :product_id)
  GROUP BY product_id, marketplace
),

-- 6. Все ключи, у которых в периоде есть продажи, возвраты или расходы.
--    UNION (не UNION ALL) убирает дубли ключа; NULL-ключи UNION тоже считает равными.
pnl_keys AS (
  SELECT product_id, marketplace FROM period_sales
  UNION
  SELECT product_id, marketplace FROM period_returns
  UNION
  SELECT product_id, marketplace FROM period_expenses
)

-- 7. Соединяем агрегаты 1:1 по ключу. IS вместо = — NULL-безопасное сравнение
--    (расход может быть без товара или без площадки).
SELECT k.product_id                                                AS product_id,
       p.name                                                      AS product_name,
       k.marketplace                                               AS marketplace,
       m.name                                                      AS marketplace_name,
       COALESCE(ps.sales_count, 0)                                 AS sales_count,
       COALESCE(ps.units_sold, 0)                                  AS units_sold,
       COALESCE(ps.gross_revenue, 0)                               AS gross_revenue,
       COALESCE(pr.refunds, 0)                                     AS refunds,
       COALESCE(ps.gross_revenue, 0) - COALESCE(pr.refunds, 0)     AS revenue,
       COALESCE(ps.cogs_sold, 0)                                   AS cogs_sold,
       COALESCE(pr.cogs_returned, 0)                               AS cogs_returned,
       COALESCE(ps.cogs_sold, 0) - COALESCE(pr.cogs_returned, 0)   AS cogs,
       COALESCE(pr.returns_count, 0)                               AS returns_count,
       COALESCE(pr.returned_units, 0)                              AS returned_units,
       COALESCE(pe.commission, 0)                                  AS commission,
       COALESCE(pe.logistics, 0)                                   AS logistics,
       COALESCE(pe.advertising, 0)                                 AS advertising,
       COALESCE(pe.other, 0)                                       AS other
FROM pnl_keys k
LEFT JOIN period_sales    ps ON ps.product_id IS k.product_id AND ps.marketplace IS k.marketplace
LEFT JOIN period_returns  pr ON pr.product_id IS k.product_id AND pr.marketplace IS k.marketplace
LEFT JOIN period_expenses pe ON pe.product_id IS k.product_id AND pe.marketplace IS k.marketplace
LEFT JOIN products        p  ON p.id   = k.product_id
LEFT JOIN marketplaces    m  ON m.code = k.marketplace
ORDER BY k.product_id IS NULL, k.product_id, k.marketplace IS NULL, k.marketplace;
