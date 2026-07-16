package com.dockyard.garage.repo;

import com.dockyard.garage.model.Spot;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface SpotRepository extends JpaRepository<Spot, Long> {
    List<Spot> findByGarageIdOrderByLevelAscLabelAsc(String garageId);
    void deleteByGarageId(String garageId);
}
